import { afterEach, expect, it, vi } from 'vitest'
import type { AgentChildWorkEvidence } from '../../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { room, setup } from '../../../../bots/bot-group-recovery.test-fixture'
import { STRUCTURED_AGENT_SESSION_CANCEL_METHOD } from '../../../../runtime/rpc/methods/structured-agent-session-cancel-method'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

async function sparingRig(
  readChildWork: () => AgentChildWorkView[],
  readChildWorkHandles: () => ReadonlySet<string>,
  duringStopGrace: () => Promise<void> = async () => {},
  sessionId = SESSION
): Promise<QueuedMessageTestRig> {
  return createQueuedMessageTestRig({
    sessionId,
    agent: 'claude',
    restartable: true,
    hostDeps: {
      statusSink: { publish: () => {}, forget: () => {}, readChildWork, readChildWorkHandles }
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      awaitStoppedRequestEnd: duringStopGrace,
      backgroundTaskStops: () => ({
        supportsTaskStop: true,
        supportsStopAll: true,
        turnStopSparesTasks: true
      })
    })
  })
}

/** The Stop button's request, as a chat surface sends it. */
async function pressStop(current: QueuedMessageTestRig, sessionId = SESSION) {
  setStructuredAgentSessionHost(current.host)
  const { groups, store } = setup()
  store.put({ ...room(), members: [{ botId: 'scout', sessionId: MEMBER_SESSION }] })
  const envelope = current.envelope({}, 'agentSession.cancel', hostTestOperationId(), sessionId)
  const result = await STRUCTURED_AGENT_SESSION_CANCEL_METHOD.handler(
    { envelope },
    { runtime: groups.runtime }
  )
  // A session-ending Stop queues its wind-down behind the Stop on this lane.
  await current.host.serialize(sessionId, async () => {})
  return result
}

const MEMBER_SESSION = 'bot-group-member-scout'

const LISTED_TASK = childRecord({
  id: 'bg-agent',
  kind: 'agent',
  providerId: 'task-1',
  stoppable: true
})

function liveBackgroundAgent(id: string): AgentChildWorkEvidence {
  return {
    type: 'live',
    observedAt: 1,
    child: {
      handle: { idKind: 'task_id', id },
      kind: 'agent',
      residency: 'background',
      state: 'working',
      stoppable: true
    }
  }
}

it('keeps the agent and its background tasks when Stop interrupts a turn that spares them', async () => {
  let childWork: AgentChildWorkView[] = []
  const current = await sparingRig(
    () => childWork,
    () => new Set(childWork.length > 0 ? ['task-1'] : [])
  )
  rig = current
  await current.workingSend()
  const child = current.host.collaboratorsForTests().sessions.get(SESSION)?.child
  expect(child?.phase).toBe('ready')
  childWork = [LISTED_TASK]
  // Every open handle is recorded in the task strip, so Stop can spare the agent.
  current.host.publishChildWorkEvidence(SESSION, [liveBackgroundAgent('task-1')])

  expect(await pressStop(current)).toMatchObject({ ok: true, value: { cancelled: true } })
  expect(current.cancelTurn).toHaveBeenCalledTimes(1)

  expect(current.closeSession).not.toHaveBeenCalled()
  expect(current.releaseAcquisition).not.toHaveBeenCalled()
  expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(child)
})

it('ends the agent on Stop when it also runs work the task strip does not list', async () => {
  let childWork: AgentChildWorkView[] = []
  const current = await sparingRig(
    () => childWork,
    () => new Set(childWork.length > 0 ? ['task-1'] : [])
  )
  rig = current
  await current.workingSend()
  childWork = [LISTED_TASK]
  // The provider reports a background agent that never made it into the listed tasks.
  current.host.publishChildWorkEvidence(SESSION, [
    liveBackgroundAgent('task-1'),
    liveBackgroundAgent('task-unlisted')
  ])

  expect(await pressStop(current)).toMatchObject({ ok: true, value: { cancelled: true } })

  expect(current.closeSession).toHaveBeenCalled()
})

it('ends the agent on Stop while a goal is active, since a spared task would wake it to go on', async () => {
  let childWork: AgentChildWorkView[] = []
  const current = await sparingRig(
    () => childWork,
    () => new Set(['task-1'])
  )
  rig = current
  await current.workingSend()
  current.providerEvents().appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 'goal' },
    {
      kind: 'status',
      text: 'Goal set: Ship it',
      threadGoal: {
        state: 'set',
        goal: {
          objective: 'Ship it',
          status: 'active',
          tokenBudget: null,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          createdAt: 1,
          updatedAt: 1
        }
      }
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await current.host.flushStreamedEvents(SESSION)
  childWork = [LISTED_TASK]
  current.host.publishChildWorkEvidence(SESSION, [liveBackgroundAgent('task-1')])

  await pressStop(current)

  expect(current.closeSession).toHaveBeenCalledTimes(1)
})

it.each([
  { from: 'a caller without a task strip', sessionId: SESSION, viaChat: false },
  { from: "a group room, on its member's session", sessionId: MEMBER_SESSION, viaChat: true }
])('ends the agent and its listed tasks on a Stop from $from', async ({ sessionId, viaChat }) => {
  let childWork: AgentChildWorkView[] = []
  const current = await sparingRig(
    () => childWork,
    () => new Set(['task-1']),
    undefined,
    sessionId
  )
  rig = current
  await current.workingSend({ sessionId })
  childWork = [LISTED_TASK]
  current.host.publishChildWorkEvidence(sessionId, [liveBackgroundAgent('task-1')])

  await (viaChat ? pressStop(current, sessionId) : current.stop())
  await current.host.serialize(sessionId, async () => {})

  expect(current.closeSession).toHaveBeenCalledTimes(1)
})

async function writeReplyTurn(
  current: QueuedMessageTestRig,
  state: 'running' | 'interrupted',
  sendId?: string
): Promise<void> {
  current.providerEvents().appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 'reply' },
    {
      kind: 'turn',
      turnId: 'reply',
      state,
      ...(sendId ? { userItemId: agentJournalSubmissionKey(sendId) } : {})
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await current.host.flushStreamedEvents(SESSION)
}

it.each([
  { reply: 'never ends', endsInGrace: false, agentCloses: 1 },
  { reply: 'ends within the first grace', endsInGrace: true, agentCloses: 0 }
])(
  'a second Stop ends the agent only while the interrupted reply still runs: it $reply',
  async ({ endsInGrace, agentCloses }) => {
    let childWork: AgentChildWorkView[] = []
    const current = await sparingRig(
      () => childWork,
      () => new Set(['task-1']),
      async () => {
        if (endsInGrace) {
          await writeReplyTurn(current, 'interrupted')
        }
      }
    )
    rig = current
    await current.settleAccepted(await current.workingSend(), 'reply')
    await writeReplyTurn(current, 'running')
    childWork = [LISTED_TASK]
    current.host.publishChildWorkEvidence(SESSION, [liveBackgroundAgent('task-1')])

    await pressStop(current)
    expect(current.closeSession).not.toHaveBeenCalled()

    await pressStop(current)
    expect(current.closeSession).toHaveBeenCalledTimes(agentCloses)
  }
)

it.each([
  { opener: 'the send the first Stop was for', opensFromSend: true, agentCloses: 1 },
  { opener: 'a finished background task', opensFromSend: false, agentCloses: 0 }
])(
  'after a Stop pressed before any turn opened, a Stop of a turn opened by $opener closes the agent $agentCloses times',
  async ({ opensFromSend, agentCloses }) => {
    let childWork: AgentChildWorkView[] = []
    const current = await sparingRig(
      () => childWork,
      () => new Set(['task-1'])
    )
    rig = current
    const sendId = await current.workingSend()
    childWork = [LISTED_TASK]
    current.host.publishChildWorkEvidence(SESSION, [liveBackgroundAgent('task-1')])

    await pressStop(current)
    await current.settleAccepted(sendId, 'reply')
    await writeReplyTurn(current, 'running', opensFromSend ? sendId : undefined)
    expect(current.closeSession).not.toHaveBeenCalled()

    await pressStop(current)
    expect(current.closeSession).toHaveBeenCalledTimes(agentCloses)
  }
)

it('Stop all evicts an idle agent with unstoppable background commands and dispatches a queued provider switch', async () => {
  const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
  const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
  const unstoppableCommand = childRecord({
    id: 'cmd-1',
    kind: 'command',
    providerId: 'codex-command:cmd-1',
    stoppable: false
  })
  let childWork: AgentChildWorkView[] = []
  const stopBackgroundTasks = vi.fn(async () => ({ cancelled: true }))
  const current = await createQueuedMessageTestRig({
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      statusSink: {
        publish: () => {},
        forget: () => {},
        readChildWork: () => childWork,
        readChildWorkHandles: () => new Set(childWork.map((item) => item.providerId!))
      }
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      backgroundTaskStops: () => ({
        supportsTaskStop: true,
        supportsStopAll: false
      }),
      stopBackgroundTasks
    })
  })
  rig = current

  // While a foreground turn is active with an unstoppable background command, Stop all must not evict the agent.
  const turn1 = await current.workingSend()
  childWork = [unstoppableCommand]
  current.host.publishChildWorkEvidence(SESSION, [
    {
      type: 'live',
      observedAt: HOST_TEST_NOW,
      child: {
        handle: { idKind: 'task_id', id: 'codex-command:cmd-1' },
        kind: 'command',
        residency: 'background',
        state: 'working',
        stoppable: false
      }
    }
  ])
  const duringTurn = await current.host.cancel(QUEUED_RIG_CALLER, {
    envelope: current.envelope(
      { scope: 'background-tasks', turnId: 'background-tasks' },
      'agentSession.cancel',
      hostTestOperationId()
    ),
    scope: 'background-tasks',
    turnId: 'background-tasks'
  })
  expect(duringTurn).toMatchObject({ ok: true, value: { cancelled: false } })
  expect(current.closeSession).not.toHaveBeenCalled()

  // Complete turn 1 while the unstoppable background shell command keeps running.
  await current.settleAccepted(turn1, 'turn-1')

  const picked = await current.send('Switch to Claude', undefined, {
    targetSelection: { agent: 'claude' }
  }).result
  expect(picked).toMatchObject({ ok: true, value: { queued: {} } })
  if (!picked.ok || !('queued' in picked.value)) {
    throw new Error('expected cross-provider send to queue while background command runs')
  }
  expect(await current.sendNow(picked.value.queued.messageId)).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'backgroundTasksRunning' }
    }
  })

  // At rest, Stop all evicts the idle outgoing agent, clears background work, and lets the switch dispatch.
  const deliveries = current.dispatch.mock.calls.length
  current.closeSession.mockImplementationOnce(async () => {
    childWork = []
    current.host.publishChildWorkEvidence(SESSION, [
      { type: 'session-ended', observedAt: HOST_TEST_NOW + 10_000 }
    ])
    return true
  })

  const stoppedAll = await current.host.cancel(QUEUED_RIG_CALLER, {
    envelope: current.envelope(
      { scope: 'background-tasks', turnId: 'background-tasks' },
      'agentSession.cancel',
      hostTestOperationId()
    ),
    scope: 'background-tasks',
    turnId: 'background-tasks'
  })
  expect(stoppedAll).toMatchObject({ ok: true, value: { cancelled: true } })
  expect(stopBackgroundTasks).not.toHaveBeenCalled()
  expect(current.closeSession).toHaveBeenCalledTimes(1)

  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(await current.drafts()).toEqual([])
})

it('Stop all at rest uses targeted stopBackgroundTasks without evicting the agent when every live task is stoppable', async () => {
  let childWork: AgentChildWorkView[] = []
  const stopBackgroundTasks = vi.fn(async () => ({ cancelled: true }))
  const current = await createQueuedMessageTestRig({
    restartable: true,
    hostDeps: {
      statusSink: {
        publish: () => {},
        forget: () => {},
        readChildWork: () => childWork,
        readChildWorkHandles: () => new Set(childWork.map((item) => item.providerId!))
      }
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      backgroundTaskStops: () => ({
        supportsTaskStop: true,
        supportsStopAll: false
      }),
      stopBackgroundTasks
    })
  })
  rig = current

  await current.settleAccepted(await current.workingSend(), 'turn-1')
  childWork = [LISTED_TASK]
  current.host.publishChildWorkEvidence(SESSION, [liveBackgroundAgent('task-1')])

  const stoppedAll = await current.host.cancel(QUEUED_RIG_CALLER, {
    envelope: current.envelope(
      { scope: 'background-tasks', turnId: 'background-tasks' },
      'agentSession.cancel',
      hostTestOperationId()
    ),
    scope: 'background-tasks',
    turnId: 'background-tasks'
  })
  expect(stoppedAll).toMatchObject({ ok: true, value: { cancelled: true } })
  expect(stopBackgroundTasks).toHaveBeenCalledTimes(1)
  expect(current.closeSession).not.toHaveBeenCalled()
})
