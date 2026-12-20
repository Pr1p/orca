// @vitest-environment happy-dom
import { useState } from 'react'
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { makeAutomation, makeAutomationListRow } from '../automations-page-fixtures'
import { useAutomationsPageListState } from '../listing/use-automations-page-list-state'
import { useAutomationsPageLocalState } from '../use-automations-page-local-state'
import { useAutomationsPageStoreState } from '../use-automations-page-store-state'
import { completeAutomationSave } from './automation-save-completion'
import type { AutomationSaveContext } from './automation-save-context'

const desktop = makeAutomationListRow({ automation: makeAutomation({ id: 'daily' }) })
const server = makeAutomationListRow({
  automation: makeAutomation({ id: 'daily', name: 'Server report' }),
  catalogRef: {
    authority: { kind: 'runtime', environmentId: 'server' },
    selector: { kind: 'self' }
  },
  hostLabel: 'Paired server'
})

vi.mock('../hosts/use-automation-host-catalog', () => ({
  useAutomationHostCatalog: () => ({
    entries: [],
    resolution: { effective: { kind: 'all' } },
    rows: { answered: true, rows: [desktop, server], capturedOwners: new Map() }
  })
}))
vi.mock('../external/use-external-automation-scope-retention', () => ({
  useExternalAutomationScopeRetention: () => {}
}))

it('keeps the edited host selected when another host lists the same automation ID first', async () => {
  const { result } = renderHook(() => {
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const store = { ...useAutomationsPageStoreState(), selectedId, setSelectedId }
    const local = useAutomationsPageLocalState(store)
    const list = useAutomationsPageListState({ store, local })
    return { local, list }
  })
  act(() => {
    result.current.list.selectAutomationRow(server.key)
    result.current.local.setEditingRowKey(server.key)
    result.current.local.setEditingAutomationId(server.automation.id)
  })
  expect(result.current.list.selectedRow).toBe(server)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the edit only needs invalidation and refresh beyond the real page state.
  const context = {
    ...result.current,
    destination: { invalidateRowHost: () => {} },
    pageRefresh: { refresh: async () => {} }
  } as unknown as AutomationSaveContext
  await act(() =>
    completeAutomationSave(context, { ...server.automation, name: 'Edited report' }, null, true)
  )

  expect(result.current.list.selectedRow?.hostLabel).toBe('Paired server')
})
