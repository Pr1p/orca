import { describe, expect, it } from 'vitest'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import {
  activityThreadMatchesSearchQuery,
  createActivityThreadSearchMatcher
} from './activity-thread-grouping'

function thread(workspace: string): AgentPaneThread {
  return {
    paneKey: 'tab:pane',
    paneTitle: 'Task',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the matcher reads only displayName and branch.
    worktree: { displayName: workspace, branch: 'main' } as AgentPaneThread['worktree'],
    repo: null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the matcher never reads the tab fixture.
    tab: {} as AgentPaneThread['tab'],
    agentType: 'claude',
    currentAgentState: null,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 0,
    latestEvent: null,
    events: [],
    unread: false
  }
}

describe('activity thread search', () => {
  it('matches composed queries against decomposed workspace names', () => {
    const entry = thread('/Users/me/Café'.normalize('NFD'))
    const query = 'café'

    expect(activityThreadMatchesSearchQuery({ thread: entry, searchQuery: query })).toBe(true)
    expect(createActivityThreadSearchMatcher(query)(entry)).toBe(true)
    expect(activityThreadMatchesSearchQuery({ thread: entry, searchQuery: 'other' })).toBe(false)
  })
})
