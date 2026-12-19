import { afterEach, expect, it, vi } from 'vitest'
import { KIMI_LAUNCH_SPEC } from '../../kimi/kimi-acp-launch-spec'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from './testing/acp-scripted-run.test-fixture'

afterEach(async () => {
  vi.useRealTimers()
  await removeScriptedAcpRunFolders()
})

it('fails a refused Kimi follow-up both when replaced and when retries run out', async () => {
  const { session, agent, steps } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: KIMI_LAUNCH_SPEC
  })
  const turns = session.turns!
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  agent.on('session/prompt', (frame) =>
    agent.fail(frame, -32600, 'Invalid request: another turn is already in progress', {
      code: 'turn.agent_busy'
    })
  )

  for (const id of ['first', 'second']) {
    turns.dispatch(
      { clientMessageId: id, prompt: [{ type: 'text', text: id }], requestedAt: 1 },
      'steer'
    )
    await tick()
    expect(turns.running).toBe(true)
  }
  await vi.advanceTimersByTimeAsync(30_000)

  const endings = steps.filter(
    (step) =>
      typeof step === 'object' && step !== null && 'kind' in step && step.kind === 'settlement'
  )
  expect(endings).toMatchObject([
    { resolution: { ending: { end: { outcome: 'failure' } } } },
    { resolution: { ending: { end: { outcome: 'failure' } } } }
  ])
  expect(turns.running).toBe(false)
})
