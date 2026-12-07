import { describe, expect, it } from 'vitest'
import { parseWorktreeList } from './git-worktree-porcelain-parser'

const HEAD = '65bdf008d12ca7692ed9f9550f3cefd908bf5fe0'

describe('parseWorktreeList', () => {
  it('reads a HEAD symref outside refs/heads as a detached worktree', () => {
    const [worktree] = parseWorktreeList(
      `worktree C:/repo\nHEAD ${HEAD}\nbranch refs/custom/head\n`
    )
    expect(worktree).toMatchObject({ branch: '', head: HEAD })
  })

  it('keeps a local branch ref', () => {
    const [worktree] = parseWorktreeList(
      `worktree C:/repo\nHEAD ${HEAD}\nbranch refs/heads/topic\n`
    )
    expect(worktree).toMatchObject({ branch: 'refs/heads/topic' })
  })
})
