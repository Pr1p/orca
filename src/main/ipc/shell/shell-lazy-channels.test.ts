import { expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import { SHELL_IPC_CHANNELS } from '../register-core-handlers/lazy-setup-ipc-handlers'
import { registerShellHandlers } from './shell'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/orca-test', isPackaged: false, on: vi.fn() },
  shell: {},
  dialog: {},
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  ipcMain: { handle: vi.fn() }
}))

it('lists every channel the shell handlers register', () => {
  const registered: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration only closes over the store.
  registerShellHandlers({} as Store, undefined, {
    handle: (channel: string) => registered.push(channel)
  })
  expect(registered.sort()).toEqual([...SHELL_IPC_CHANNELS].sort())
})
