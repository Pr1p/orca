import { describe, expect, it } from 'vitest'
import { formatCompactCount } from './workspace-space-format'

describe('formatCompactCount', () => {
  it('keeps small counts and the existing thousand precision', () => {
    expect(formatCompactCount(0)).toBe('0')
    expect(formatCompactCount(999)).toBe('999')
    expect(formatCompactCount(1000)).toBe('1.0k')
    expect(formatCompactCount(1500)).toBe('1.5k')
    expect(formatCompactCount(9950)).toBe('9.9k')
    expect(formatCompactCount(9999)).toBe('10.0k')
    expect(formatCompactCount(10_000)).toBe('10k')
    expect(formatCompactCount(999_499)).toBe('999k')
  })

  it('carries a rounded thousand into millions instead of printing 1000k', () => {
    expect(formatCompactCount(999_500)).toBe('1.0m')
    expect(formatCompactCount(999_950)).toBe('1.0m')
    expect(formatCompactCount(1_000_000)).toBe('1.0m')
    expect(formatCompactCount(1_500_000)).toBe('1.5m')
    expect(formatCompactCount(10_000_000)).toBe('10m')
  })
})
