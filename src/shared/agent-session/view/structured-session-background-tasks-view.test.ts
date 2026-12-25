import { expect, it } from 'vitest'
import {
  structuredSessionBackgroundTasksHoldWork,
  structuredSessionBackgroundTasksView
} from './structured-session-background-tasks-view'

it('does not offer provider Stop for an orchestration-only roster', () => {
  const view = structuredSessionBackgroundTasksView(
    {
      state: 'monitoring',
      workerDock: { revision: 'epoch:1', open: true },
      children: [],
      supportsStopAll: true
    },
    null
  )
  expect(view.offersStopAll).toBe(false)
})

it('retains untargeted Stop for unlisted provider work during a turn', () => {
  const view = structuredSessionBackgroundTasksView(
    {
      state: 'monitoring',
      incomplete: true,
      children: [],
      supportsStopAll: true
    },
    'turn-1'
  )
  expect(view.offersStopAll).toBe(true)
})

it('counts live child work as held work, but not a worker-dock marker alone', () => {
  const dockOnly = {
    state: 'monitoring' as const,
    workerDock: { revision: 'epoch:2', open: false },
    children: []
  }
  expect(structuredSessionBackgroundTasksHoldWork(dockOnly)).toBe(false)
  expect(
    structuredSessionBackgroundTasksHoldWork({
      ...dockOnly,
      children: [
        {
          id: 'child-1',
          kind: 'agent',
          state: 'working',
          membership: 'live',
          firstObservedAt: 1,
          observedAt: 1,
          stoppable: true,
          invocation: { invocationId: 'invocation-1', generation: 1 }
        }
      ]
    })
  ).toBe(true)
})

it('offers Stop all at rest when live background commands have no per-task Stop, but not during an active turn', () => {
  const unstoppableCommand = {
    id: 'cmd-1',
    providerId: 'codex-command:cmd-1',
    kind: 'command' as const,
    state: 'working' as const,
    membership: 'live' as const,
    firstObservedAt: 1,
    observedAt: 1,
    stoppable: false,
    invocation: { invocationId: 'invocation-1', generation: 1 }
  }
  const roster = {
    state: 'monitoring' as const,
    supportsTaskStop: true,
    supportsStopAll: false,
    children: [unstoppableCommand]
  }
  expect(structuredSessionBackgroundTasksView(roster, null).offersStopAll).toBe(true)
  expect(structuredSessionBackgroundTasksView(roster, 'turn-1').offersStopAll).toBe(false)

  // Individually stoppable children keep per-task stops without offering Stop all.
  expect(
    structuredSessionBackgroundTasksView(
      {
        ...roster,
        children: [{ ...unstoppableCommand, stoppable: true }]
      },
      null
    ).offersStopAll
  ).toBe(false)

  // Settled unstoppable rows never offer Stop all.
  expect(
    structuredSessionBackgroundTasksView(
      {
        ...roster,
        children: [{ ...unstoppableCommand, state: 'done', membership: 'settled' }]
      },
      null
    ).offersStopAll
  ).toBe(false)

  // Providers without per-task or provider-wide Stop all still offer at-rest Stop all for live work.
  expect(
    structuredSessionBackgroundTasksView(
      {
        state: 'monitoring',
        supportsTaskStop: false,
        supportsStopAll: false,
        children: [unstoppableCommand]
      },
      null
    ).offersStopAll
  ).toBe(true)
})
