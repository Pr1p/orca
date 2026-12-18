import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  visibleProjectCatalog,
  visibleProjectGroups
} from '../../migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import {
  assertWslMoveProjectWritable,
  assertWslMoveWorkspaceWritable,
  loadWslMoveFence,
  shouldDropWslMoveProjectUpdate
} from './wsl-move-scope-guard'

const DISTRO = 'Ubuntu-24.04'
let userDataPath = ''
let emptyPath = ''

const group = (id: string, overrides: Partial<ProjectGroup> = {}): ProjectGroup => ({
  id,
  name: id,
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0,
  ...overrides
})

const repo = (id: string, overrides: Partial<Repo> = {}): Repo => ({
  id,
  path: `/work/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...overrides
})

const folder = (id: string, overrides: Partial<FolderWorkspace> = {}): FolderWorkspace => ({
  id,
  projectGroupId: 'group-1',
  name: id,
  folderPath: `/work/${id}`,
  executionHostId: 'local',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0,
  ...overrides
})

function store(repos: Repo[], groups: ProjectGroup[], folders: FolderWorkspace[] = []) {
  return {
    getRepos: () => repos,
    getProjectGroups: () => groups,
    getFolderWorkspaces: () => folders,
    getSshTargets: () => [],
    getProjectHostSetups: () => []
  }
}

function seedRetainedMove(): void {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-retained-'))
  emptyPath = mkdtempSync(join(tmpdir(), 'wsl-move-retained-empty-'))
  seedWslMoveCutover(
    userDataPath,
    wslMoveCutoverFixture(
      'move-1',
      'retained',
      {},
      { repoIds: ['repo-moved'], folderWorkspaceIds: ['folder-moved'] },
      undefined,
      DISTRO
    )
  )
  loadWslMoveFence(userDataPath)
}

afterEach(() => {
  if (emptyPath) {
    loadWslMoveFence(emptyPath)
  }
  if (userDataPath) {
    rmSync(userDataPath, { recursive: true, force: true })
  }
  if (emptyPath) {
    rmSync(emptyPath, { recursive: true, force: true })
  }
  userDataPath = ''
  emptyPath = ''
})

describe('a committed WSL move retains source rows', () => {
  it('refuses edits with the host it now runs on, not the retry wording', () => {
    seedRetainedMove()

    expect(() => assertWslMoveProjectWritable(undefined, { repoId: 'repo-moved' })).toThrowError(
      `This project now runs on its ${DISTRO} WSL host, so its terminals open there. Use it on this computer again to open one here. From the CLI, target that host with --environment wsl:ubuntu-24.04.`
    )
    expect(() =>
      shouldDropWslMoveProjectUpdate(undefined, { repoId: 'repo-moved' }, { isUnread: true })
    ).toThrowError(new RegExp(`now runs on its ${DISTRO} WSL host`))
    expect(() =>
      assertWslMoveWorkspaceWritable(undefined, 'repo-moved::\\\\wsl.localhost\\Ubuntu\\home\\dev')
    ).toThrowError(new RegExp(`now runs on its ${DISTRO} WSL host`))
  })

  it('still refuses mid-move rows with the retry wording', () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-fenced-'))
    emptyPath = mkdtempSync(join(tmpdir(), 'wsl-move-fenced-empty-'))
    seedWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture(
        'move-1',
        'source-fenced',
        {},
        { repoIds: ['repo-fenced'] },
        undefined,
        DISTRO
      )
    )
    loadWslMoveFence(userDataPath)

    expect(() => assertWslMoveProjectWritable(undefined, { repoId: 'repo-fenced' })).toThrowError(
      'This project is moving to its WSL host. Try again when the move finishes.'
    )
  })

  it('hides local groups left with only retained members, while keeping visible, remote and empty groups', () => {
    seedRetainedMove()
    const repos = [
      repo('repo-moved', { projectGroupId: 'g-only-retained' }),
      repo('repo-shown', { projectGroupId: 'g-with-local-member' }),
      repo('repo-hosted', {
        projectGroupId: 'g-with-host-member',
        executionHostId: 'runtime:env-1'
      })
    ]
    const folders = [folder('folder-moved', { projectGroupId: 'g-only-retained-folder' })]
    const groups = [
      group('g-only-retained'),
      group('g-only-retained-folder'),
      group('g-with-local-member'),
      group('g-with-host-member'),
      group('g-empty'),
      group('g-only-retained', {
        connectionId: 'ssh-target-1',
        executionHostId: 'ssh:ssh-target-1'
      })
    ]

    const visible = visibleProjectGroups(store(repos, groups, folders), () => userDataPath)
    expect(visible.map((entry) => `${entry.executionHostId ?? 'local'}:${entry.id}`)).toEqual([
      'local:g-with-local-member',
      'local:g-with-host-member',
      'local:g-empty',
      'ssh:ssh-target-1:g-only-retained'
    ])
    const catalog = visibleProjectCatalog(store(repos, groups, folders), () => userDataPath)
    expect(
      catalog.projectGroups.map((entry) => `${entry.executionHostId ?? 'local'}:${entry.id}`)
    ).toEqual([
      'local:g-with-local-member',
      'local:g-with-host-member',
      'local:g-empty',
      'ssh:ssh-target-1:g-only-retained'
    ])
  })
})
