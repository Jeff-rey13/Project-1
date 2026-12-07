import { describe, it, expect } from 'vitest'
import { svy21, formatDate } from './format.js'

describe('svy21', () => {
  it('maps the SVY21 origin to its false easting and northing', () => {
    // EPSG:3414 defines this point as 28001.642 E, 38744.572 N.
    const [e, n] = svy21(1.366666666666667, 103.8333333333333)
    expect(e).toBeCloseTo(28001.642, 3)
    expect(n).toBeCloseTo(38744.572, 3)
  })

  it('increases easting to the east and northing to the north', () => {
    const [e0, n0] = svy21(1.35, 103.82)
    const [e1, n1] = svy21(1.36, 103.83)
    expect(e1).toBeGreaterThan(e0)
    expect(n1).toBeGreaterThan(n0)
  })
})

describe('formatDate', () => {
  it('formats ISO dates without timezone drift', () => {
    expect(formatDate('2025-03-04')).toMatch(/4 Mar 2025/)
    expect(formatDate('')).toBe('')
  })
})
