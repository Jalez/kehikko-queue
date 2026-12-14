import { describe, expect, test } from 'bun:test'

import { anchorOf, TIME_AXIS } from '../src/components/axis.tsx'

/*
 * The glance charts' time axis: the first time anchored at its start and the last at its end, so neither crosses the
 * plot's edge, and no tick size under the plot, so a label hangs inside the room reserved for it. `visual/shoot.mjs`
 * measures the labels as Chromium draws them, at every width, light and dark.
 */

describe('the time axis', () => {
  test('the first at its start, the last at its end, any between centred, one alone at its end', () => {
    expect(anchorOf(1, [1, 2, 3])).toBe('start')
    expect(anchorOf(2, [1, 2, 3])).toBe('middle')
    expect(anchorOf(3, [1, 2, 3])).toBe('end')
    expect(anchorOf(3, [3])).toBe('end')
  })

  test('its labels fit the height reserved: no tick size, a 12 px line under the margin', () => {
    expect(TIME_AXIS.tickSize).toBe(0)
    expect(TIME_AXIS.tickMargin + 12).toBeLessThanOrEqual(TIME_AXIS.height)
  })
})
