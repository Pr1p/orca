import { describe, expect, it } from 'vitest'
import { isMacControlClick } from './browser-reload-control'

describe('isMacControlClick', () => {
  it('recognizes macOS Ctrl-click without treating Cmd+Ctrl-click as secondary click', () => {
    expect(isMacControlClick({ ctrlKey: true, metaKey: false }, true)).toBe(true)
    expect(isMacControlClick({ ctrlKey: true, metaKey: true }, true)).toBe(false)
  })

  it('does not block Ctrl-click on other platforms', () => {
    expect(isMacControlClick({ ctrlKey: true, metaKey: false }, false)).toBe(false)
    expect(isMacControlClick({ ctrlKey: false, metaKey: false }, true)).toBe(false)
  })
})
