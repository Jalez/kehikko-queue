/**
 * The axes of the glance charts: their labels inside the chart's box, at every width.
 *
 * - The time axis's height is reserved (`TIME_AXIS`): a label's line hangs from the top of the axis, never past the
 *   <svg>'s bottom, which clips it.
 * - The first time is anchored at its start and the last at its end (`EdgeTick`), so neither crosses the plot's left
 *   or right edge; any between is centred on its time.
 * - A value up the side stays on one line (`ValueTick`).
 *
 * `visual/shoot.mjs` measures the drawn labels (`axisLabelsWrong`) at 640, 380, 280 and 200 px, light and dark.
 */

/** The labels' font size. */
export const TICK_PX = 10
/** The room under the plot for the times: their 12 px line box (10 px text, its descenders) and `tickMargin` above it. */
export const AXIS_PX = 16

/**
 * Spread on every time axis: no tick mark, so Recharts puts a label's `y` `tickMargin` below the top of the axis
 * (with its default tick size, 6 px more, and the label hangs past the <svg>'s bottom).
 */
export const TIME_AXIS = { tickLine: false, axisLine: false, tickSize: 0, tickMargin: 2, height: AXIS_PX, interval: 0 } as const

/** How a label at `value` is anchored among `ticks`: the first at its start, the last at its end, any other centred. */
export function anchorOf(value: number, ticks: readonly number[]): 'start' | 'middle' | 'end' {
  if (value === ticks.at(-1)) return 'end'
  if (value === ticks[0]) return 'start'
  return 'middle'
}

/** One time label, for Recharts' `tick`: hung from the top of the axis, anchored by `anchorOf`. */
export function EdgeTick({ x, y, payload, ticks, format }: { x?: number | string; y?: number | string; payload?: { value: number }; ticks: readonly number[]; format: (value: number) => string }) {
  const value = Number(payload?.value ?? 0)
  return (
    <text x={x} y={y} dominantBaseline="hanging" textAnchor={anchorOf(value, ticks)} fontSize={TICK_PX} fill="var(--muted-foreground)">
      {format(value)}
    </text>
  )
}

/** One value label up the side, for Recharts' `tick`: on one line, never wrapped, centred on its value. */
export function ValueTick({ x, y, payload, textAnchor, format }: { x?: number | string; y?: number | string; payload?: { value: number }; textAnchor?: string; format: (value: number) => string }) {
  return (
    <text x={x} y={y} dominantBaseline="central" textAnchor={textAnchor === 'start' || textAnchor === 'middle' ? textAnchor : 'end'} fontSize={TICK_PX} fill="var(--muted-foreground)">
      {format(Number(payload?.value ?? 0))}
    </text>
  )
}
