import { expect, it } from 'vitest'
import { getRecipeStepFailure } from './ephemeral-vm-recipe-step'

const recipe = { id: 'dev', name: 'Dev', create: './create.sh' }

it('distinguishes a cancelled VM create from an external termination', () => {
  const killed = { stdout: '', stderr: '', exitCode: null, signal: 'SIGTERM' } as const

  expect(getRecipeStepFailure(recipe, 'create', { ...killed, aborted: true })?.errorCode).toBe(
    'provisionCancelled'
  )
  expect(getRecipeStepFailure(recipe, 'create', killed)?.errorCode).toBe('recipeExitedWithoutCode')
})

it('lets a create that exits cleanly on cancellation pass its result on for cleanup', () => {
  const stopped = { stdout: '', stderr: '', exitCode: 0, signal: null, aborted: true } as const
  const stdout = JSON.stringify({
    schemaVersion: 1,
    connection: {
      type: 'ssh',
      target: { label: 'Dev', host: 'example.invalid', port: 22, username: 'dev' },
      projectRoot: '/workspace'
    }
  })

  expect(getRecipeStepFailure(recipe, 'create', stopped)?.errorCode).toBe('provisionCancelled')
  expect(getRecipeStepFailure(recipe, 'create', { ...stopped, stdout })).toBeNull()
})
