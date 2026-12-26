import { describe, expect, it } from 'vitest'
import { getPullRequestGenerationRecordKey } from './pull-request-generation'

describe('getPullRequestGenerationRecordKey', () => {
  it('keeps generation records separate for same-id worktrees on different hosts', () => {
    const localKey = getPullRequestGenerationRecordKey({
      worktreeId: 'repo::/workspace',
      worktreePath: '/workspace',
      repoId: 'repo',
      branch: 'feature',
      ownerHostId: 'local'
    })
    const remoteKey = getPullRequestGenerationRecordKey({
      worktreeId: 'repo::/workspace',
      worktreePath: '/workspace',
      repoId: 'repo',
      branch: 'feature',
      ownerHostId: 'ssh:remote'
    })

    expect(localKey).not.toBe(remoteKey)
  })
})
