import { tmpdir } from 'node:os'
import type { spawn } from 'node:child_process'
import { expect, it, vi } from 'vitest'
import { completeFakeSpawn, createFakeSpawnedChild } from '../../__fixtures__/fake-spawned-child'
import { runEphemeralVmRecipeStart } from './ephemeral-vm-recipe-runner'

const recipe = { id: 'dev', name: 'Dev', create: './create.sh' }
const validStdout = JSON.stringify({
  schemaVersion: 1,
  connection: {
    type: 'ssh',
    target: { label: 'Dev', host: 'example.invalid', port: 22, username: 'dev' },
    projectRoot: '/workspace'
  }
})

function createTestSpawn(
  onSpawn: (child: ReturnType<typeof createFakeSpawnedChild>) => void
): typeof spawn {
  const mocked = vi.fn(() => {
    const child = createFakeSpawnedChild(0)
    onSpawn(child)
    return child
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runRecipeCommand only invokes the two-argument piped shell overload of spawn.
  return mocked as unknown as typeof spawn
}

function spawnRespondingToCancel(stdout: string): {
  controller: AbortController
  spawnCommand: typeof spawn
} {
  const controller = new AbortController()
  const spawnCommand = createTestSpawn((child) => {
    child.kill.mockImplementation(() => {
      completeFakeSpawn(child, { stdout, code: 0 })
      return true
    })
    queueMicrotask(() => controller.abort())
  })
  return { controller, spawnCommand }
}

it('reports cancelled creates with blank or partial stdout as provisionCancelled while keeping normal parse errors', async () => {
  const partialJson = '{"schemaVersion":1,'

  for (const stdout of ['', partialJson]) {
    const { controller, spawnCommand } = spawnRespondingToCancel(stdout)
    const cancelled = await runEphemeralVmRecipeStart({
      recipe,
      repoPath: tmpdir(),
      signal: controller.signal,
      spawnCommand
    })
    expect(cancelled).toMatchObject({ ok: false, errorCode: 'provisionCancelled' })
  }

  const malformed = await runEphemeralVmRecipeStart({
    recipe,
    repoPath: tmpdir(),
    spawnCommand: createTestSpawn((child) => {
      queueMicrotask(() => completeFakeSpawn(child, { stdout: partialJson, code: 0 }))
    })
  })
  expect(malformed).toMatchObject({ ok: false, errorCode: 'recipeResultNotJsonObject' })
})

it('preserves a complete VM result when create finishes during cancellation', async () => {
  const { controller, spawnCommand } = spawnRespondingToCancel(validStdout)
  const completed = await runEphemeralVmRecipeStart({
    recipe,
    repoPath: tmpdir(),
    signal: controller.signal,
    spawnCommand
  })
  expect(completed).toMatchObject({
    ok: true,
    result: {
      schemaVersion: 1,
      connection: {
        type: 'ssh',
        projectRoot: '/workspace'
      }
    }
  })
})
