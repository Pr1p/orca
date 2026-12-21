import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import type * as WslTranscriptFsAccess from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'

// Mirrors WSL_TRANSCRIPT_RUNNING_LEASE_MS in wsl-transcript-running-admission.ts.
const RUNNING_LEASE_MS = 5_000
const WSL_UNC_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\.claude'
const WINDOWS_CWD = 'C:\\work\\app'

const state = vi.hoisted(
  (): {
    localHome: string
    stopped: boolean
    clock: number
    leaseUntil: number
    guarded: { op: string; path: string }[]
    refusals: number
    rawUnc: string[]
  } => ({
    localHome: '',
    stopped: false,
    clock: 0,
    leaseUntil: 0,
    guarded: [],
    refusals: 0,
    rawUnc: []
  })
)

function mapUncPath(path: string): string {
  const normalized = path.replaceAll('/', '\\')
  if (normalized === WSL_UNC_HOME) {
    return state.localHome
  }
  const prefix = `${WSL_UNC_HOME}\\`
  if (normalized.startsWith(prefix)) {
    return `${state.localHome}\\${normalized.slice(prefix.length).replaceAll('\\', '/')}`
  }
  throw new Error(`unexpected path outside the simulated WSL home: ${path}`)
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const rejectRawUnc =
    (op: 'stat' | 'lstat' | 'open') =>
    (...args: unknown[]) => {
      const target = args[0]
      if (
        typeof target === 'string' &&
        target.replaceAll('/', '\\').toLowerCase().startsWith('\\\\wsl.localhost\\')
      ) {
        state.rawUnc.push(`${op}:${target}`)
        return Promise.reject(new Error(`direct UNC ${op}: ${target}`))
      }
      return Reflect.apply(actual[op], actual, args)
    }
  return {
    ...actual,
    stat: rejectRawUnc('stat'),
    lstat: rejectRawUnc('lstat'),
    open: rejectRawUnc('open')
  }
})

vi.mock('../../native-chat/transcript-filesystem/wsl-transcript-fs-access', async () => {
  const actual = await vi.importActual<typeof WslTranscriptFsAccess>(
    '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
  )
  const files = await import('node:fs/promises')
  const { wslTranscriptFsDistroNotRunningError } =
    await import('../../native-chat/transcript-filesystem/wsl-transcript-fs-error')

  const admit = (op: string, path: string) => {
    state.guarded.push({ op, path })
    if (state.stopped) {
      if (state.clock >= state.leaseUntil) {
        state.refusals++
        throw wslTranscriptFsDistroNotRunningError('Ubuntu', 'stopped')
      }
      return
    }
    state.leaseUntil = state.clock + RUNNING_LEASE_MS
  }

  return {
    ...actual,
    wslGatedLstat: async (path: string) => {
      admit('lstat', path)
      return files.lstat(mapUncPath(path))
    },
    transcriptFileProofStat: async (path: string) => {
      admit('statProof', path)
      const info = await files.stat(mapUncPath(path), { bigint: true })
      return { isFile: info.isFile(), size: info.size, mtimeNs: info.mtimeNs, ino: info.ino }
    },
    transcriptFileStat: async (path: string) => {
      admit('stat', path)
      return files.stat(mapUncPath(path))
    },
    openTranscriptFile: async (path: string) => {
      admit('open', path)
      return files.open(mapUncPath(path), 'r')
    },
    readTranscriptFile: async (
      handle: {
        read: (buffer: Buffer, offset: number, length: number, position: number) => Promise<unknown>
      },
      path: string,
      buffer: Buffer,
      offset: number,
      length: number,
      position: number
    ) => {
      admit('read', path)
      return handle.read(buffer, offset, length, position)
    },
    closeTranscriptHandle: async (handle: { close?: () => Promise<void> }) => {
      await handle.close?.()
    }
  }
})

import { createClaudeAtRestHistoryReconciler } from './claude-at-rest-history'
import * as fixture from './claude-at-rest-history.test-fixture'

const { BASE_CLAUDE_ROWS, claudeTurn, readTexts, TEST_PROVIDER, writeClaudeRows } = fixture

beforeEach(() => {
  Object.assign(state, {
    localHome: '',
    stopped: false,
    clock: 0,
    leaseUntil: 0,
    guarded: [],
    refusals: 0,
    rawUnc: []
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fixture.cleanupClaudeAtRestHarnesses()
})

it('stays off the UNC mount when the distro stops after the running lease expires', async () => {
  const chat = await fixture.setupClaudeAtRestHarness({
    admittedHome: WSL_UNC_HOME,
    launchDirectory: WINDOWS_CWD,
    transcriptBucket: '-mnt-c-work-app',
    rows: [
      ...BASE_CLAUDE_ROWS,
      ...claudeTurn('1', 'd0', 10, 'Terminal follow-up', 'Terminal reply')
    ]
  })
  state.localHome = chat.configDir
  const uncTranscriptPath = `${WSL_UNC_HOME}\\projects\\-mnt-c-work-app\\${TEST_PROVIDER}.jsonl`
  const reconciler = createClaudeAtRestHistoryReconciler()

  await reconciler.reconcile({ record: chat.view, journal: chat.journal, logger: chat.logger })
  expect(await readTexts(chat.journal)).toContain('Terminal reply')
  expect(reconciler.cacheSize).toBe(1)
  expect(state.guarded).toContainEqual({ op: 'lstat', path: uncTranscriptPath })
  expect(state.guarded).toContainEqual({ op: 'statProof', path: uncTranscriptPath })
  expect(state.guarded).toContainEqual({ op: 'open', path: uncTranscriptPath })
  expect(state.guarded).toContainEqual({ op: 'read', path: uncTranscriptPath })
  expect(state.rawUnc).toEqual([])

  const cursor = chat.journal.cursor()
  const texts = await readTexts(chat.journal)
  const appendSpy = vi.spyOn(chat.journal, 'appendSteps')
  state.guarded = []
  state.stopped = true
  state.clock += RUNNING_LEASE_MS

  await reconciler.reconcile({ record: chat.view, journal: chat.journal, logger: chat.logger })

  // The cached proof is rechecked through the gate, never through a raw UNC stat.
  expect(state.refusals).toBeGreaterThan(0)
  expect(state.guarded).toContainEqual({ op: 'statProof', path: uncTranscriptPath })
  expect(state.guarded.some((entry) => entry.op === 'lstat')).toBe(false)
  expect(state.rawUnc).toEqual([])
  expect(appendSpy).not.toHaveBeenCalled()
  expect(chat.journal.cursor()).toEqual(cursor)
  expect(await readTexts(chat.journal)).toEqual(texts)

  // A fresh write is still visible after the distro comes back and the lease is renewed.
  state.stopped = false
  await writeClaudeRows(chat.transcriptPath, [
    ...BASE_CLAUDE_ROWS,
    ...claudeTurn('1', 'd0', 10, 'Terminal follow-up', 'Terminal reply'),
    ...claudeTurn('2', 'd1', 20, 'Back online', 'Recovered reply')
  ])
  await reconciler.reconcile({ record: chat.view, journal: chat.journal, logger: chat.logger })
  expect(await readTexts(chat.journal)).toContain('Recovered reply')
})
