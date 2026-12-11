import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { readCliAgentLaunch } from './agent-launch-request'

// An explicitly blank --prompt used to read as "flag omitted", so a script passing --prompt "$TASK"
// with an unset variable launched the agent idle and exited 0 instead of failing.
function clientWithSpy() {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const call = vi.spyOn(client, 'call').mockImplementation(async () => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'rt' },
    result: {}
  }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  return { client, call }
}

describe('blank --prompt on agent launch', () => {
  beforeEach(() => vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, undefined))
  afterEach(() => vi.unstubAllEnvs())

  it.each(['', '   '])('agent launch rejects %j before any request', async (value) => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([
      ['agent', 'claude'],
      ['prompt', value]
    ])
    await expect(
      dispatch(['agent', 'launch'], { flags, client, cwd: '/tmp', json: true })
    ).rejects.toThrow('--prompt requires non-whitespace text')
    expect(call).not.toHaveBeenCalled()
  })

  it('worktree create rejects a blank --prompt before creating anything', async () => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([
      ['name', 'fix-blank-prompt'],
      ['agent', 'claude'],
      ['prompt', '']
    ])
    await expect(
      dispatch(['worktree', 'create'], { flags, client, cwd: '/tmp', json: true })
    ).rejects.toThrow('--prompt requires non-whitespace text')
    expect(call).not.toHaveBeenCalled()
  })

  it('keeps a real --prompt as submitted work', () => {
    const launch = readCliAgentLaunch(new Map([['prompt', 'Write the design doc']]), 'claude', {
      createsWorktree: false
    })
    expect(launch.prompt).toEqual({ text: 'Write the design doc', delivery: 'submit' })
  })

  it('omitting --prompt still launches without initial work', () => {
    const launch = readCliAgentLaunch(new Map(), 'claude', { createsWorktree: true })
    expect(launch.prompt).toBeUndefined()
  })
})
