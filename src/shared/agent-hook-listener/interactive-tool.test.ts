import { expect, test } from 'vitest'
import { summarizeApprovalInput } from './interactive-tool'

// An emoji straddling the 200-code-unit cut must not leave a lone high surrogate: it renders as
// U+FFFD on the approval card and makes JSON.stringify emit an escaped lone surrogate strict parsers reject.
test('summarizeApprovalInput does not split an astral character at the 200-unit cut', () => {
  expect(summarizeApprovalInput({ command: `${'x'.repeat(199)}😀tail` })).toBe(
    `${'x'.repeat(199)}…`
  )
})
