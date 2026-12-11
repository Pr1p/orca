import { expect, it } from 'vitest'
import type { Worktree } from '../../worktree/types'
import {
  deriveAiVaultScopeSessionPaths,
  deriveAiVaultWorkspaceScopePaths
} from './ai-vault-scope-paths'
import { createAiVaultScopeCwdMatcher } from './ai-vault-scope-cwd-match'

type ScopeWorktree = Pick<
  Worktree,
  'id' | 'path' | 'priorWorktreeIds' | 'projectId' | 'repoId' | 'taskFolderRoot'
>

function worktree(overrides: Partial<ScopeWorktree> = {}): ScopeWorktree {
  return {
    id: 'repo-1::/work/task/repo',
    path: '/work/task/repo',
    repoId: 'repo-1',
    ...overrides
  }
}

it('scopes a task workspace to its checkout path and task folder root (#64125)', () => {
  const active = worktree({ taskFolderRoot: '/work/task' })
  expect(deriveAiVaultWorkspaceScopePaths(active, [])).toEqual(['/work/task/repo', '/work/task'])
  expect(deriveAiVaultScopeSessionPaths(active, [], { scope: 'workspace' })).toEqual([
    '/work/task/repo',
    '/work/task'
  ])
  // The shared collector also seeds the project scope, so root sessions resolve there too.
  expect(deriveAiVaultScopeSessionPaths(active, [], { scope: 'project' })).toContain('/work/task')
})

it('omits a task folder root that is missing, non-absolute, or the checkout itself', () => {
  expect(deriveAiVaultWorkspaceScopePaths(worktree(), [])).toEqual(['/work/task/repo'])
  expect(
    deriveAiVaultWorkspaceScopePaths(worktree({ taskFolderRoot: 'relative/root' }), [])
  ).toEqual(['/work/task/repo'])
  expect(
    deriveAiVaultWorkspaceScopePaths(worktree({ taskFolderRoot: '/work/task/repo' }), [])
  ).toEqual(['/work/task/repo'])
})

it('matches root sessions but keeps a sibling task directory out of scope', () => {
  const inScope = createAiVaultScopeCwdMatcher(
    deriveAiVaultWorkspaceScopePaths(worktree({ taskFolderRoot: '/work/task' }), [])
  )
  expect(inScope('/work/task')).toBe(true)
  expect(inScope('/work/task/repo/src')).toBe(true)
  expect(inScope('/work/other-task')).toBe(false)
})
