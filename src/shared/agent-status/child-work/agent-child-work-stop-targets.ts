// UI, command admission and host Stop resolution share the same child records and targeting rules.

import type { AgentChildWorkOutcome } from './agent-status-child-work'
import type { AgentChildWorkEvidence } from './agent-status-child-work-evidence'
import { isLiveChildWork } from './agent-status-child-work-liveness'
import type { AgentChildWorkView } from './agent-status-child-work-view'

/** Which stop controls a provider honours. Provider capability, not a fact about any one task. */
export type AgentSessionBackgroundTaskStops = {
  /** A stop can name one task. */
  supportsTaskStop: boolean
  /** An untargeted "stop everything" exists. */
  supportsStopAll: boolean
  /** Interrupting a turn leaves running background tasks alone. */
  turnStopSparesTasks?: boolean
}

/** Offer targeted Stop only for live, stoppable children with provider IDs; admission uses the same rule. */
export function agentChildWorkViewOffersStop(view: AgentChildWorkView): boolean {
  return view.membership !== 'settled' && view.stoppable && view.providerId !== undefined
}

/** Live child work with no per-task Stop (nor provider-wide Stop all); at rest only ending the agent stops it. */
export function hasUnstoppableLiveChildWork(
  views: readonly AgentChildWorkView[] | undefined,
  stops?: Pick<AgentSessionBackgroundTaskStops, 'supportsTaskStop' | 'supportsStopAll'>
): boolean {
  const supportsTaskStop = stops?.supportsTaskStop === true
  if (!supportsTaskStop && stops?.supportsStopAll === true) {
    return false
  }
  return (views ?? []).some(
    (view) =>
      view.membership !== 'settled' &&
      isLiveChildWork(view) &&
      (!supportsTaskStop || !agentChildWorkViewOffersStop(view))
  )
}

/** Target taskId, or all children offered targeted Stop when no taskId is given. */
export function agentChildWorkStopTargets(
  views: readonly AgentChildWorkView[] | undefined,
  taskId?: string
): (AgentChildWorkView & { providerId: string })[] {
  return (views ?? []).flatMap((view) =>
    agentChildWorkViewOffersStop(view) &&
    view.providerId !== undefined &&
    (taskId === undefined || view.providerId === taskId)
      ? [{ ...view, providerId: view.providerId }]
      : []
  )
}

/** Provider-accepted Stop; outcome describes the captured run when reported, including already finished runs. */
export type AgentChildWorkStopAcknowledgement = {
  taskId: string
  outcome?: AgentChildWorkOutcome
}

/** Bind acknowledgements to lifetimes captured before send so late replies cannot end a restarted run. */
export function agentChildWorkStopEvidence(
  targets: readonly (AgentChildWorkView & { providerId: string })[],
  acknowledged: readonly AgentChildWorkStopAcknowledgement[] | undefined,
  observedAt: number
): AgentChildWorkEvidence[] {
  return (acknowledged ?? []).flatMap((ack) => {
    const target = targets.find((view) => view.providerId === ack.taskId)
    return target
      ? [
          {
            type: 'stop-acknowledged' as const,
            observedAt,
            childWorkId: target.id,
            handleId: target.providerId,
            invocation: { ...target.invocation },
            ...(ack.outcome !== undefined ? { outcome: ack.outcome } : {})
          }
        ]
      : []
  })
}
