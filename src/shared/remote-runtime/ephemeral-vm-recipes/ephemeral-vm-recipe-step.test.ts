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
