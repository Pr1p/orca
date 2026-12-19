import { afterEach, expect, it, vi } from 'vitest'
import { prepareRendererForAppRestart } from '../../../../../shared/app-lifecycle/shutdown/renderer-restart-preparation'
import {
  ORCA_APP_RESTART_ABORTED_EVENT,
  ORCA_APP_RESTART_STARTED_EVENT
} from '../../../../../shared/updater/updater-renderer-events'
import { __clearSelfWriteRegistryForTests } from '../external-changes/editor-self-write-registry'
import { attachEditorAutosaveController } from './editor-autosave-controller'
import {
  createEditorStore,
  createFakeEditorDisk,
  stubEditorWindowWithDisk,
  withLoadedBaselines
} from './editor-autosave-controller-test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  __clearSelfWriteRegistryForTests()
})

it('autosaves the unstaged diff that prevented a restart', async () => {
  vi.useFakeTimers()
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ '/repo/file.ts': 'before' }))
  const store = createEditorStore()
  store.setState({ workspaceSessionReady: true, hydrationSucceeded: true })
  store.getState().openDiff('wt-1', '/repo/file.ts', 'file.ts', 'typescript', false)
  const file = store.getState().openFiles[0]
  const detach = attachEditorAutosaveController(withLoadedBaselines(store, disk))
  try {
    store.getState().setEditorDraft(file.id, 'edited')
    store.getState().markFileDirty(file.id, true)

    await expect(
      prepareRendererForAppRestart(window, {
        startedEventName: ORCA_APP_RESTART_STARTED_EVENT,
        abortedEventName: ORCA_APP_RESTART_ABORTED_EVENT,
        awaitCheckpoint: () => Promise.resolve()
      })
    ).rejects.toThrow('cannot be backed up')

    await vi.runAllTimersAsync()
    expect(disk.files.get('/repo/file.ts')).toBe('edited')
    expect(store.getState().openFiles[0].isDirty).toBe(false)
  } finally {
    detach()
  }
})
