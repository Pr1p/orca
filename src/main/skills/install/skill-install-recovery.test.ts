import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSkillBundleArchive } from '../bundle-archive/skill-bundle-creation'
import { nativeSkillInstallFilesystem } from '../filesystem/skill-install-filesystem'
import { createSkillPackageArchive } from '../package-archive/skill-package-creation'
import { extractSkillPackageArchive } from '../package-archive/skill-package-extraction'
import {
  readSkillInstallReceipt,
  writeSkillStateFile,
  type SkillInstallReceiptV1
} from '../transaction-state/skill-install-provenance'
import { installSkillBundle } from './skill-bundle-installation'
import {
  recoverSkillInstallTransaction,
  skillInstallJournalPath,
  type SkillInstallJournalV1
} from './skill-install-recovery'
import { installLocalSkillPackage } from './skill-install-transaction'

const roots: string[] = []

async function packageVersion(root: string, versionId: string, body: string) {
  const source = join(root, `source-${versionId}`)
  await mkdir(source)
  await writeFile(
    join(source, 'SKILL.md'),
    `---\nname: recovery-skill\ndescription: Recovery\n---\n\n${body}\n`
  )
  return createSkillPackageArchive({
    sourceDirectory: source,
    archivePath: join(root, `${versionId}.tar.gz`),
    packageId: 'package_1',
    versionId
  })
}

async function interruptedUpdate(phase: SkillInstallJournalV1['phase']): Promise<{
  root: string
  canonicalPath: string
  stateDirectory: string
  journal: SkillInstallJournalV1
}> {
  const root = await mkdtemp(join(tmpdir(), 'orca-skill-recovery-test-'))
  roots.push(root)
  const first = await packageVersion(root, 'version_1', '# First')
  const second = await packageVersion(root, 'version_2', '# Second')
  const destinationRoot = join(root, 'skills')
  const stateDirectory = join(root, 'state')
  const input = {
    operationId: 'install-first',
    archivePath: first.archivePath,
    destinationRoot,
    stateDirectory,
    scope: 'global' as const,
    destinationIdentity: 'global:test',
    hostIdentity: 'test',
    expectedPackageDigest: first.manifest.packageDigest
  }
  await installLocalSkillPackage(input)
  const canonicalPath = join(destinationRoot, 'recovery-skill')
  const previous = await readSkillInstallReceipt(stateDirectory, canonicalPath)
  if (!previous) {
    throw new Error('fixture receipt missing')
  }
  const extractionPath = join(destinationRoot, '.orca-skill-extract-recovery')
  const stagingPath = join(destinationRoot, '.recovery-skill.orca-staging-recovery')
  const backupPath = join(destinationRoot, '.recovery-skill.orca-backup-recovery')
  await extractSkillPackageArchive({
    archivePath: second.archivePath,
    destinationDirectory: extractionPath,
    expectedPackageDigest: second.manifest.packageDigest
  })
  await rename(join(extractionPath, 'skill'), stagingPath)
  await rename(canonicalPath, backupPath)
  await rename(stagingPath, canonicalPath)
  const receipt: SkillInstallReceiptV1 = {
    ...previous,
    versionId: second.manifest.versionId,
    packageDigest: second.manifest.packageDigest,
    archiveSha256: second.archiveSha256,
    previousVersionId: previous.versionId,
    installedAt: new Date().toISOString(),
    fileModes: second.manifest.files.map((file) => ({
      path: file.path,
      executable: file.executable
    }))
  }
  const journal: SkillInstallJournalV1 = {
    schemaVersion: 1,
    operation: 'install',
    phase,
    canonicalPath,
    extractionPath,
    stagingPath,
    backupPath,
    backupDigest: first.manifest.packageDigest,
    stagingFileModes: second.manifest.files,
    backupFileModes: first.manifest.files,
    receipt
  }
  await writeSkillStateFile(skillInstallJournalPath(stateDirectory, canonicalPath), journal)
  return { root, canonicalPath, stateDirectory, journal }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('skill install recovery', () => {
  it('restores the previous skill and allows retry after cancelling a bundle update', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-skill-bundle-recovery-'))
    roots.push(root)
    const sourceDirectory = join(root, 'source')
    await mkdir(sourceDirectory)
    const bundle = async (versionId: string) => {
      await writeFile(
        join(sourceDirectory, 'SKILL.md'),
        `---\nname: recovery-skill\ndescription: Recovery\n---\n\n# ${versionId}\n`
      )
      const archive = await createSkillBundleArchive({
        sources: [{ sourceDirectory, id: 'item_1' }],
        archivePath: join(root, `${versionId}.tar.gz`),
        packageId: 'package_1',
        versionId,
        bundleName: 'team-skills'
      })
      return {
        operationId: versionId,
        archivePath: archive.archivePath,
        packageId: archive.manifest.packageId,
        versionId,
        bundleDigest: archive.manifest.bundleDigest,
        selectedSkillIds: ['item_1'],
        homeDirectory: root,
        orcaStateDirectory: join(root, 'state'),
        scope: 'global' as const,
        hostIdentity: 'test',
        destinationIdentity: 'global:test',
        detectedProviders: ['codex']
      }
    }
    await installSkillBundle(await bundle('first'))
    const update = await bundle('second')
    const canonicalPath = join(root, '.agents', 'skills', 'recovery-skill')
    const controller = new AbortController()
    const cancelled = await installSkillBundle({
      ...update,
      signal: controller.signal,
      filesystem: {
        ...nativeSkillInstallFilesystem,
        async rename(source, target) {
          await nativeSkillInstallFilesystem.rename(source, target)
          if (source === canonicalPath) {
            controller.abort()
          }
        }
      }
    })

    expect(cancelled.status).toBe('cancelled')
    expect(await readFile(join(canonicalPath, 'SKILL.md'), 'utf8')).toContain('# first')
    const retry = await installSkillBundle({ ...update, operationId: 'retry' })
    expect(retry.skills[0].status).toBe('updated')
    expect(await readFile(join(canonicalPath, 'SKILL.md'), 'utf8')).toContain('# second')
  })

  it('publishes provenance for a placed destination that has no new receipt', async () => {
    const fixture = await interruptedUpdate('canonical-placed')

    await recoverSkillInstallTransaction(fixture.stateDirectory, fixture.canonicalPath)

    expect(
      (await readSkillInstallReceipt(fixture.stateDirectory, fixture.canonicalPath))?.versionId
    ).toBe('version_2')
    expect(await readFile(join(fixture.canonicalPath, 'SKILL.md'), 'utf8')).toContain('# Second')
    await expect(readFile(fixture.journal.backupPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      readFile(skillInstallJournalPath(fixture.stateDirectory, fixture.canonicalPath))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects journal paths outside the canonical parent without removing them', async () => {
    const fixture = await interruptedUpdate('canonical-placed')
    const outside = join(fixture.root, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'keep.txt'), 'keep')
    await writeSkillStateFile(
      skillInstallJournalPath(fixture.stateDirectory, fixture.canonicalPath),
      {
        ...fixture.journal,
        backupPath: outside
      }
    )

    await expect(
      recoverSkillInstallTransaction(fixture.stateDirectory, fixture.canonicalPath)
    ).rejects.toThrow('skill-install-journal-invalid')
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('preserves a journal path whose bytes no longer match the recorded identity', async () => {
    const fixture = await interruptedUpdate('canonical-placed')
    await writeFile(join(fixture.journal.backupPath, 'local.md'), 'changed after crash')

    await expect(
      recoverSkillInstallTransaction(fixture.stateDirectory, fixture.canonicalPath)
    ).rejects.toThrow('skill-install-recovery-conflict')
    expect(await readFile(join(fixture.journal.backupPath, 'local.md'), 'utf8')).toBe(
      'changed after crash'
    )
  })
})
