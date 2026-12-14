import { useRef } from 'react'
import { Area, AreaChart, CartesianGrid, Line, ReferenceDot, ReferenceLine, XAxis, YAxis } from 'recharts'

import { NoticeMark } from '@/components/notice-mark'
import { Plot } from '@/components/plot'
import { ChartContainer, type ChartConfig } from '@/components/ui/chart'
import { CHART_HINTS, clock, computerSaid, coreRows, coresLine, cpuTip, HEAD_HEIGHT, holdNotice, niceTop, PAD_X, PAD_Y, queueNow, queueOver, queueSaid, queueTip, ROW_GAP, SUB_HEIGHT, tileLayout, WINDOW_SAID, wholeSaid, type CoreRow, type Notice, type TileLayout } from '@/glance'
import { useBox } from '@/use-box'
import type { Machine, Point } from '@/wire/api'

import { spaceRunsChartSaid, spaceRunsTip, type SpaceRunsPoint } from '@/space-runs'
import { KEPT_MS } from '../../queue/busy.ts'
import type { RunView } from '../../queue/queue.ts'
import { IDLE_KEY, MOST_KEY } from '../../queue/load.ts'

/**
 * The two tiles a person reads at a glance: the waiting (how many runs are in line, over the last half
 * hour, with the running as a second, labelled line) and the whole computer (every core's busy share of the
 * computer, stacked into the total, against the share kept free for the person; why the next run waits, in
 * words). The latest results are not a tile: the list and the footer say them. Each says its numbers in words, and each chart is an image with its sentence: a chart is
 * never the only place a number is. Stacked as rows in a narrow container, side by side from 360 px.
 * The tiles have no cards: a hairline between them, tight padding, the plot edge to edge. In one
 * column a tile's title, words and number are one row with the plot directly under it (`tileLayout`):
 * a sparkline under 260 px, axes and gridlines from there. Pointing at a chart, touching it or
 * arrowing through it from the keyboard shows a small solid tooltip outside the plot (`Plot`).
 * Colours are the page's tokens (`--chart-*`), in both themes; 
 */

const QUEUE: ChartConfig = { waiting: { label: 'Waiting', color: 'var(--chart-queue)' }, running: { label: 'Running', color: 'var(--chart-pass)' } }
const CPU: ChartConfig = { total: { label: 'Whole computer', color: 'var(--chart-load)' } }
const MARGIN = { top: 2, right: 0, bottom: 0, left: 0 }
/* Room for the top tick's text above the plot and the last time's below it, so no axis is clipped. */
const AXES_MARGIN = { top: 6, right: 4, bottom: 0, left: 0 }

/**
 * `width`: the tiles' row, when the tests say it; else measured. `onOpen`: pressing a chart opens the
 * setting it is about — the Whole computer chart the share kept free, the Waiting chart Runs at once.
 * `spaceRuns`: the Space runs chart's points (`useSpaceRuns`); from two of them it is the third tile of the row,
 * over the same window: three across from `THREE_FROM`, two with it the whole row under them, one per row narrow.
 */
export function Glance({ runs, machine, points = [], spaceRuns = [], now, width, onOpen }: { runs: readonly RunView[]; machine: Machine; points?: readonly Point[]; spaceRuns?: readonly SpaceRunsPoint[]; now: number; width?: number; onOpen?: (key: string) => void }) {
  const row = useRef<HTMLDivElement>(null)
  const measured = useBox(row)
  const third = spaceRuns.length > 1
  const layout = tileLayout(width ?? measured?.width ?? null, third ? 3 : 2)
  const queue = queueNow(runs, machine)
  const over = queueOver(runs, now)
  const last = points.at(-1) ?? null
  const rows = coreRows(points)
  const notice = holdNotice(machine, last, runs)
  const held = notice?.text ?? null
  const top = niceTop(Math.max(1, ...over.map((one) => Math.max(one.waiting, one.running))))
  return (
    /* No cards: the grid's 1 px gap shows the border colour between tiles, which stand on the page's own background. */
    <div ref={row} className={`bg-border grid min-w-0 shrink-0 grid-cols-1 gap-px @min-[360px]:grid-cols-2 ${third ? '@min-[540px]:grid-cols-3' : ''}`} data-testid="glance" data-axes={layout.axes} data-compact={layout.compact}>
      <Tile layout={layout} title="Waiting" label="Runs waiting in the queue" value={queue.waiting ? `${queue.waiting} waiting` : 'none waiting'} sub={`${queue.running}/${queue.most} running`} testId="tile-queue">
        <Plot said={queueSaid(queue)} count={over.length} kind="line" height={layout.plot} tip={(i) => queueTip(over[i]!, queue.most)} testId="tile-queue" hint={onOpen ? CHART_HINTS.queue : undefined} onOpen={onOpen ? () => onOpen(MOST_KEY) : undefined}>
          {(active) => (
            <AreaPlot data={over} dataKey="waiting" also="running" config={QUEUE} axes={layout.axes} active={active} top={top} step format={(v) => String(v)} />
          )}
        </Plot>
      </Tile>
      <Tile
        layout={layout}
        title="Whole computer"
        label="Whole computer CPU"
        value={wholeSaid(last)}
        sub={last ? `${coresLine(last)} · ${WINDOW_SAID}` : `measured ${WINDOW_SAID}`}
        notices
        notice={notice}
        testId="tile-load"
      >
        <Plot said={computerSaid(machine, points, held)} count={rows.length > 1 ? rows.length : 0} kind="line" height={layout.plot} tip={(i) => cpuTip(points[i]!)} testId="tile-load" hint={onOpen ? CHART_HINTS.cpu : undefined} onOpen={onOpen ? () => onOpen(IDLE_KEY) : undefined}>
          {(active) => (rows.length > 1 ? <CoresPlot rows={rows} cores={last?.cores.length ?? 0} axes={layout.axes} active={active} kept={machine.idleAbove} /> : null)}
        </Plot>
      </Tile>
      {third ? <SpaceRunsTile layout={layout} points={spaceRuns} /> : null}
    </div>
  )
}

/**
 * Every core as its own band, each its busy share of the WHOLE computer, stacked so the top is the total,
 * which is drawn as a line over them. The bands are one colour in two shades, a hairline of the page's
 * background between them: a core is told apart by its place, and named in the tooltip and the sentence,
 * never by colour alone. The dashed line is where the share kept free for the person begins.
 */
function CoresPlot({ rows, cores, axes, active, kept }: { rows: readonly CoreRow[]; cores: number; axes: boolean; active: number | null; kept: number }) {
  const first = rows[0]?.at ?? 0
  const last = rows.at(-1)?.at ?? 0
  const on = active === null ? null : rows[active]
  return (
    <ChartContainer config={CPU} className="aspect-auto size-full" data-cores={cores}>
      <AreaChart data={rows as CoreRow[]} margin={axes ? AXES_MARGIN : MARGIN} accessibilityLayer={false}>
        {axes ? <CartesianGrid vertical={false} stroke="var(--border)" /> : null}
        <YAxis hide={!axes} width={axes ? 38 : 0} domain={[0, 100]} ticks={[0, 100]} tickFormatter={(v: number) => `${v}%`} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} interval={0} />
        <XAxis hide={!axes} dataKey="at" type="number" domain={[first, last]} ticks={[first, last]} interval={0} tickLine={false} axisLine={false} height={16} tick={<EdgeTick />} />
        {Array.from({ length: cores }, (_, i) => (
          <Area key={i} dataKey={`c${i}`} stackId="cores" type="monotone" stroke="var(--background)" strokeWidth={0.5} fill="var(--color-total)" fillOpacity={i % 2 ? 0.18 : 0.32} isAnimationActive={false} />
        ))}
        <Line dataKey="total" type="monotone" stroke="var(--color-total)" strokeWidth={2} dot={false} isAnimationActive={false} />
        <ReferenceLine y={100 - kept} stroke="var(--muted-foreground)" strokeDasharray="3 3" />
        {on ? <ReferenceLine x={on.at} stroke="var(--muted-foreground)" strokeDasharray="2 2" /> : null}
        {on ? <ReferenceDot x={on.at} y={on.total} r={3} fill="var(--color-total)" stroke="var(--background)" /> : null}
      </AreaChart>
    </ChartContainer>
  )
}

/** The first time anchored at its start and the last at its end, so neither runs off the plot. */
function EdgeTick({ x, y, payload, index }: { x?: number | string; y?: number | string; payload?: { value: number }; index?: number }) {
  return (
    <text x={x} y={y} dy={10} textAnchor={index === 0 ? 'start' : 'end'} fontSize={10} fill="var(--muted-foreground)">
      {clock(Number(payload?.value ?? 0))}
    </text>
  )
}

function AreaPlot<T extends { at: number }>({
  data,
  dataKey,
  also,
  config,
  axes,
  active,
  top,
  step = false,
  format,
}: {
  data: readonly T[]
  dataKey: keyof T & string
  /** A second series drawn as a line over the first, labelled in the config. */
  also?: keyof T & string
  config: ChartConfig
  axes: boolean
  active: number | null
  top: number
  step?: boolean
  format: (value: number) => string
}) {
  const first = data[0]?.at ?? 0
  const last = data.at(-1)?.at ?? 0
  const on = active === null ? null : data[active]
  return (
    <ChartContainer config={config} className="aspect-auto size-full">
      <AreaChart data={data as T[]} margin={axes ? AXES_MARGIN : MARGIN} accessibilityLayer={false}>
        {axes ? <CartesianGrid vertical={false} stroke="var(--border)" /> : null}
        <YAxis hide={!axes} width={axes ? 32 : 0} domain={[0, top]} ticks={[0, top]} tickFormatter={format} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} interval={0} allowDecimals={false} />
        <XAxis hide={!axes} dataKey="at" type="number" domain={[first, last]} ticks={[first, last]} interval={0} tickLine={false} axisLine={false} height={16} tick={<EdgeTick />} />
        {on ? <ReferenceLine x={on.at} stroke="var(--muted-foreground)" strokeDasharray="2 2" /> : null}
        <Area dataKey={String(dataKey)} type={step ? 'stepAfter' : 'monotone'} stroke={`var(--color-${dataKey})`} fill={`var(--color-${dataKey})`} fillOpacity={0.25} strokeWidth={2} isAnimationActive={false} />
        {also ? <Area dataKey={String(also)} type={step ? 'stepAfter' : 'monotone'} stroke={`var(--color-${also})`} fill="none" strokeWidth={1.5} strokeDasharray="4 2" isAnimationActive={false} /> : null}
        {on ? <ReferenceDot x={on.at} y={Number(on[dataKey])} r={3} fill={`var(--color-${dataKey})`} stroke="var(--background)" /> : null}
      </AreaChart>
    </ChartContainer>
  )
}

/**
 * A glance tile, with no card of its own: tight padding, the page's background, a hairline between
 * it and the next (the grid's gap). In one column (`compact`) its title, line in words and number are
 * one row, the plot directly under it; side by side the words go on a line under the title. Nothing
 * overlays the plot but the tooltips, which sit outside it.
 *
 * A tile that can have a notice (`notices`: why a run is held) keeps a slot for its icon at the end of the
 * title, notice or not (`NoticeMark`): a notice is an icon with its sentence as its tooltip, never a line, so
 * nothing in the tile moves when one comes or goes. Under 240 px in one row its line in words gives way to the
 * slot (it would be cut to a letter): the number beside it and the chart's sentence still say it.
 */
function Tile({ layout, title, label, value, sub, notices = false, notice = null, className = '', testId, children }: { layout: TileLayout; /** More of the grid's placement (the third tile's span). */ className?: string; title: string; /** What a screen reader calls the tile, when its title alone would be taken for the list's section of the same name. */ label?: string; value: string; sub: string; /** The tile keeps a slot on its title row for a notice's icon. */ notices?: boolean; notice?: Notice | null; testId: string; children: React.ReactNode }) {
  const inHead = layout.compact
  const words = (
    <p className={`text-muted-foreground min-w-0 truncate text-[11px] ${inHead ? 'flex-1' : ''} ${inHead && notices ? '@max-[239px]:hidden' : ''}`} style={{ lineHeight: `${inHead ? HEAD_HEIGHT : SUB_HEIGHT}px` }} title={sub} data-testid={`${testId}-sub`}>
      {sub}
    </p>
  )
  return (
    <section aria-label={label ?? title} className={`bg-background flex min-w-0 flex-col ${className}`} style={{ padding: `${PAD_Y}px ${PAD_X}px`, rowGap: ROW_GAP }} data-testid={testId}>
      <div className="flex min-w-0 items-baseline justify-between gap-2" style={{ height: HEAD_HEIGHT, lineHeight: `${HEAD_HEIGHT}px` }} data-testid={`${testId}-head`}>
        {notices ? (
          <div className="flex shrink-0 items-center gap-1 self-stretch">
            <h2 className="text-muted-foreground shrink-0 text-[10px] font-medium tracking-wide uppercase">{title}</h2>
            <NoticeMark notice={notice} testId={testId} />
          </div>
        ) : (
          <h2 className="text-muted-foreground shrink-0 text-[10px] font-medium tracking-wide uppercase">{title}</h2>
        )}
        {inHead ? words : null}
        <p className="min-w-0 truncate text-sm font-semibold tabular-nums" data-testid={`${testId}-value`} title={value}>
          {value}
        </p>
      </div>
      {inHead ? null : words}
      {children}
    </section>
  )
}

const SPACE_RUNS: ChartConfig = { atWork: { label: 'At work', color: 'var(--chart-pass)' }, waiting: { label: 'Waiting', color: 'var(--chart-queue)' } }

/**
 * Space runs over time, the third tile of the glance row: how many runs spaces had at work in every project (the area)
 * and how many starts waited (the dashed line) over the same window as the Whole computer chart, machine-wide as the
 * other two. No limit line: a limit is a project's own, so the tooltip says each project's (`limitsSaid`). Its points come only from reads on the host's news and the CPU sampler's tick
 * (`useSpaceRuns`): it has no clock of its own. Three across from 540 px; with two across it takes the whole row
 * under them; one per row narrower, a compact row under 360 px and a sparkline under 260 px.
 */
function SpaceRunsTile({ layout, points }: { layout: TileLayout; points: readonly SpaceRunsPoint[] }) {
  const last = points.at(-1)!
  const top = niceTop(Math.max(1, ...points.map((one) => Math.max(one.atWork, one.waiting))))
  return (
    <Tile layout={layout} className="@min-[360px]:col-span-2 @min-[540px]:col-span-1" title="Space runs" label="Space runs over time" value={`${last.atWork} at work`} sub={`${last.waiting ? `${last.waiting} waiting` : 'none waiting'}${last.projects.length > 1 ? ` · ${last.projects.length} projects` : ''} · last ${Math.round(KEPT_MS / 60_000)} min`} testId="tile-space-runs">
      <Plot said={spaceRunsChartSaid(points)} count={points.length} kind="line" height={layout.plot} tip={(i) => spaceRunsTip(points[i]!)} testId="tile-space-runs">
        {(active) => <AreaPlot data={points} dataKey="atWork" also="waiting" config={SPACE_RUNS} axes={layout.axes} active={active} top={top} step format={(v) => String(v)} />}
      </Plot>
    </Tile>
  )
}
