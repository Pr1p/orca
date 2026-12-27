import { describe, expect, it } from 'vitest'
import { matches } from './BotWhoCanAskPicker'

describe('who-can-ask picker name matching', () => {
  it('matches canonically equivalent names', () => {
    expect(matches('Café', 'café')).toBe(true)
  })
})
