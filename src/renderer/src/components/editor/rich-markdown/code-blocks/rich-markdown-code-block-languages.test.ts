import { describe, expect, it } from 'vitest'
import {
  getCodeBlockLanguageLabel,
  getCodeBlockLanguageValue,
  isKnownCodeBlockLanguage
} from './rich-markdown-code-block-languages'

describe('rich markdown code block language values', () => {
  it('keeps uppercase built-in fences selected after options mount', () => {
    expect(getCodeBlockLanguageValue('BASH')).toBe('bash')
    expect(getCodeBlockLanguageLabel('BASH')).toBe('Bash')
    expect(isKnownCodeBlockLanguage('BASH')).toBe(true)
  })

  it('uses the same canonical value for the deferred selected option', () => {
    expect({
      value: getCodeBlockLanguageValue('BASH'),
      label: getCodeBlockLanguageLabel('BASH')
    }).toEqual({ value: 'bash', label: 'Bash' })
  })

  it('preserves arbitrary fence names', () => {
    expect(getCodeBlockLanguageValue('custom-lang')).toBe('custom-lang')
    expect(getCodeBlockLanguageLabel('custom-lang')).toBe('custom-lang')
    expect(isKnownCodeBlockLanguage('custom-lang')).toBe(false)
  })
})
