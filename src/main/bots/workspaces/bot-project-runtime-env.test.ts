import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import { ProjectSecretResolver } from '../../credentials/project-secrets/project-secret-resolver'
import type {
  ProjectRuntimeContextStore,
  ResolveProjectRuntimeContextArgs
} from '../../runtime/project-context/project-runtime-context-resolver'
import { resolveBotProjectRuntimeEnv, resolveBotSessionEnv } from './bot-project-runtime-env'

const sampleProject: Project = {
  id: 'proj_bot',
  displayName: 'Bot Project',
  badgeColor: '#3b82f6',
  sourceRepoIds: ['repo-api'],
  members: [
    { id: 'm1', displayName: 'api', kind: 'git', repoId: 'repo-api' },
    { id: 'm2', displayName: 'docs', kind: 'git', repoId: 'repo-docs' }
  ],
  config: {
    envVars: { APP_ENV: 'staging' },
    secretDeclarations: [
      { name: 'API_KEY', required: true },
      { name: 'UNBOUND_SECRET', required: true }
    ]
  },
  createdAt: 1,
  updatedAt: 1
}

function makeStore(): ProjectRuntimeContextStore {
  const setup: ProjectHostSetup = {
    id: 'setup-1',
    projectId: 'proj_bot',
    repoId: 'repo-api',
    hostId: 'local',
    displayName: 'api',
    path: '/tmp/api',
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  }
  return {
    getRepo: () => undefined,
    getProjects: () => [sampleProject],
    getProjectHostSetups: () => [setup]
  }
}

function makeSecretResolver(): NonNullable<ResolveProjectRuntimeContextArgs['resolveSecrets']> {
  const resolver = new ProjectSecretResolver({
    readHostVaultSecret: async () => 'secret-api-value'
  })
  return (args) =>
    resolver.resolve({
      projectId: args.projectId,
      declarations: args.declarations,
      stage: args.stage,
      bindings: [
        {
          projectId: 'proj_bot',
          hostId: 'local',
          name: 'API_KEY',
          value: { kind: 'host-vault', sealedRef: 'api' },
          updatedAt: 1
        }
      ]
    })
}

describe('resolveBotProjectRuntimeEnv', () => {
  it('injects granted secrets only on owner turns and fails closed when a granted secret is unbound', async () => {
    const store = makeStore()
    const resolveSecrets = makeSecretResolver()

    const ownerOk = await resolveBotProjectRuntimeEnv({
      bot: {
        id: 'bot-2',
        projectId: 'proj_bot',
        projectSecretGrants: ['API_KEY'],
        skillProjects: ['repo-extra']
      },
      store,
      isOwnerTurn: true,
      resolveSecrets
    })
    expect(ownerOk.env).toEqual({ APP_ENV: 'staging', API_KEY: 'secret-api-value' })
    expect(ownerOk.effectiveSkillRepoIds).toEqual(['repo-api', 'repo-docs', 'repo-extra'])

    const nonOwner = await resolveBotProjectRuntimeEnv({
      bot: {
        id: 'bot-2',
        projectId: 'proj_bot',
        projectSecretGrants: ['API_KEY', 'UNBOUND_SECRET']
      },
      store,
      isOwnerTurn: false,
      resolveSecrets
    })
    expect(nonOwner.env).toEqual({ APP_ENV: 'staging' })

    await expect(
      resolveBotProjectRuntimeEnv({
        bot: {
          id: 'bot-2',
          projectId: 'proj_bot',
          projectSecretGrants: ['UNBOUND_SECRET']
        },
        store,
        isOwnerTurn: true,
        resolveSecrets
      })
    ).rejects.toThrow(/UNBOUND_SECRET/)
  })

  it('keeps Claude auto memory enabled when project env selects managed settings', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-bot-runtime-env-'))
    const managed = join(root, 'managed-settings.json')
    const configDir = join(root, 'claude')
    const cwd = join(root, 'workspace')
    await writeFile(managed, '{"autoMemoryEnabled":true}')
    vi.stubEnv('CLAUDE_CODE_MANAGED_SETTINGS_PATH', join(root, 'host-managed-settings.json'))
    sampleProject.config = {
      ...sampleProject.config,
      envVars: { CLAUDE_CODE_MANAGED_SETTINGS_PATH: managed }
    }
    try {
      const env = await resolveBotSessionEnv(
        {
          id: 'bot-2',
          projectId: 'proj_bot',
          projectSecretGrants: [],
          skillProjects: []
        },
        makeStore(),
        'claude',
        { configDir, cwd }
      )
      expect(env).toEqual({ CLAUDE_CODE_MANAGED_SETTINGS_PATH: managed })
    } finally {
      sampleProject.config = {
        ...sampleProject.config,
        envVars: { APP_ENV: 'staging' }
      }
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps Claude auto memory enabled when host env selects managed settings', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-bot-runtime-env-'))
    const managed = join(root, 'host-managed-settings.json')
    const configDir = join(root, 'claude')
    const cwd = join(root, 'workspace')
    await writeFile(managed, '{"autoMemoryEnabled":true}')
    vi.stubEnv('CLAUDE_CODE_MANAGED_SETTINGS_PATH', managed)
    sampleProject.config = {
      ...sampleProject.config,
      envVars: { APP_ENV: 'staging' }
    }
    try {
      const env = await resolveBotSessionEnv(
        {
          id: 'bot-2',
          projectId: 'proj_bot',
          projectSecretGrants: [],
          skillProjects: []
        },
        makeStore(),
        'claude',
        { configDir, cwd }
      )
      expect(env).toEqual({ APP_ENV: 'staging' })
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })
})
