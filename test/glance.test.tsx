import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { Screen } from '../src/app.tsx'
import {
  AXES_HEIGHT,
  PAD_X,
  PAD_Y,
  SPARK_HEIGHT,
  TIP_LINE_MAX,
  atLeast,
  clip,
  clock,
  columnHeight,
  indexAt,
  levelOf,
  busiest,
  computerSaid,
  coreRows,
  cpuTip,
  holding,
  niceTop,
  queueNow,
  queueSaid,
  queueTip,
  recentResults,
  resultsSaid,
  queueOver,
  queueLine,
  stepped,
  tileLayout,
  tipAlign,
  tipLines,
  tipSide,
  type Tip,
} from '../src/glance.ts'
import type { Api, Machine, Overview } from '../src/wire/api.ts'
import type { Host } from '../src/wire/use-kehikot.ts'
import { TOUCH_MS, resetTips } from '../src/lib/one-tip.ts'
import { aRun } from './inbox.test.ts'
import { aPoint, streams } from './streams.ts'

/*
 * The page at a glance (issue #19): in a small container only the queue, the strain and the recent
 * results; each run and its details as the container grows; never "needs your attention".
 */

afterEach(cleanup)

const machine: Machine = { cores: 12, most: 2, idleAbove: 30, waitMinutes: 10 }
const POINTS = [aPoint(80, { at: 0 }), aPoint(62, { at: 60_000 }), aPoint(70, { at: 120_000 })]
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))))

const host = (over: Partial<Host> = {}): Host => ({
  where: 'hosted',
  project: 'p',
  projectPath: '/p',
  projectId: null,
  epic: 'queue',
  parts: [],
  theme: 'light',
  header: () => {},
  activity: () => {},
  request: async () => ({}),
  picked: [],
  ...over,
})

function fakeApi(runs: Overview['runs'], at: Machine = machine, points = POINTS) {
  const said: string[] = []
  const api: Api = {
    ...streams(points).api,
    runs: async () => ({ runs, machine: at }),
    output: async (id) => ({ text: `output of ${id}`, next: 10, size: 10 }),
    cancel: async (id) => (said.push(`cancel ${id}`), { runs, machine: at }),
    move: async (id, to) => (said.push(`move ${id} ${to}`), { runs, machine: at }),
    release: async (id) => (said.push(`release ${id}`), { runs, machine: at }),
  }
  return { api, said }
}

const RUNS = [
  aRun({ id: 'w1', label: 'waiting one', state: 'queued', startedAt: null, finishedAt: null, exit: null, position: 1, waiting: 'Next: waiting for one of the 2 running to finish.' }),
  aRun({ id: 'u1', label: 'unit', state: 'running', startedAt: 4000, finishedAt: null, exit: null }),
  aRun({ id: 'f1', label: 'broken', state: 'failed', startedAt: 1000, finishedAt: 3000 }),
  aRun({ id: 'p1', label: 'lint', state: 'passed', exit: 0, startedAt: 2000, finishedAt: 3500 }),
  aRun({ id: 'e1', label: 'red first', state: 'passed', exit: 0, expect: 'fail', startedAt: 2000, finishedAt: 3600 }),
]

describe('levels, from the container\'s own size', () => {
  test('a short container is a glance; narrow or short a list; then rows; roomy is full; unmeasured is full', () => {
    expect(levelOf({ width: 380, height: 200 })).toBe('glance')
    expect(levelOf({ width: 200, height: 600 })).toBe('list')
    expect(levelOf({ width: 280, height: 600 })).toBe('list')
    expect(levelOf({ width: 380, height: 300 })).toBe('list')
    expect(levelOf({ width: 380, height: 450 })).toBe('rows')
    expect(levelOf({ width: 700, height: 700 })).toBe('full')
    expect(levelOf(null)).toBe('full')
    expect(atLeast('rows', 'list')).toBe(true)
    expect(atLeast('glance', 'list')).toBe(false)
  })
})

describe('what a glance says', () => {
  test('the queue: running of the most at once, and waiting', () => {
    expect(queueSaid(queueNow(RUNS, machine))).toBe('1 waiting, 1 of 2 running.')
    expect(queueSaid({ running: 0, waiting: 0, most: 4 })).toBe('none waiting, 0 of 4 running.')
    expect(queueLine({ running: 1, waiting: 2 })).toBe('2 waiting · 1 running')
    expect(queueLine({ running: 0, waiting: 0 })).toBe('none waiting · 0 running')
  })
  test('how many waited and how many ran at each moment of the window, the last one now', () => {
    const over = queueOver(RUNS, 5000, 4000, 4)
    expect(over.map((one) => one.waiting)).toEqual([4, 2, 2, 1, 1])
    expect(over.map((one) => one.running)).toEqual([1, 3, 2, 1, 1])
    expect(over.at(-1)!.at).toBe(5000)
  })
  test('a run cancelled in line stops waiting when it ended; one still queued waits to now', () => {
    const runs = [
      aRun({ id: 'c', state: 'cancelled', queuedAt: 1000, startedAt: null, finishedAt: 3000, exit: null }),
      aRun({ id: 'q', state: 'queued', queuedAt: 2500, startedAt: null, finishedAt: null, exit: null }),
    ]
    expect(queueOver(runs, 4000, 3000, 3).map((one) => [one.at, one.waiting, one.running])).toEqual([[1000, 1, 0], [2000, 1, 0], [3000, 1, 0], [4000, 1, 0]])
  })
  test('the whole computer: now, its window, the rule, what holds the next run and the range', () => {
    expect(computerSaid(machine, POINTS, null)).toBe(
      'Whole computer: 30% busy, 3.6 of 12 cores busy, measured every 2 s while this page is open. Busiest core: 1 at 30%. '
        + 'Keep 30% of the computer free; a run starts while its own cores are free on top of that (3.6 of 12 cores). Over the last 2 min it went from 20% to 38% busy.',
    )
    expect(computerSaid(machine, [aPoint(15)], '0 cores free, needs 2')).toContain('The next run waits: 0 cores free, needs 2.')
    expect(computerSaid(machine, [], null)).toBe('Whole computer: not read yet. Keep 30% of the computer free; a run starts while its own cores are free on top of that.')
  })
  test('why the first run in line waits, from its kind\'s cores; nothing waiting, nothing held', () => {
    expect(holding(machine, aPoint(45), RUNS)).toBe('1 core free, needs 2')
    const typecheck = RUNS.map((run) => (run.id === 'w1' ? { ...run, kind: 'typecheck' as const } : run))
    expect(holding(machine, aPoint(45), typecheck)).toBeNull()
    expect(holding(machine, aPoint(45), RUNS.filter((run) => run.state !== 'queued'))).toBeNull()
    expect(holding(machine, null, RUNS)).toBeNull()
    expect(holding(machine, aPoint(62, { pressure: 'critical' }), RUNS)).toBe('memory pressure critical')
  })
  test('each core is its share of the whole computer; the shares stack to the total', () => {
    const point = aPoint(50, { cores: [100, 80, 20, 0] })
    const [row] = coreRows([point])
    expect(row).toEqual({ at: 60_000, total: 50, c0: 25, c1: 20, c2: 5, c3: 0 })
    expect(row!.c0! + row!.c1! + row!.c2! + row!.c3!).toBe(row!.total)
    expect(busiest(point)).toEqual({ core: 1, busy: 100 })
  })
  test('the latest results, oldest first, with their counts and the latest one', () => {
    const results = recentResults(RUNS)
    expect(results.map((one) => [one.id, one.state, one.seconds])).toEqual([
      ['f1', 'failed', 2],
      ['p1', 'passed', 2],
      ['e1', 'passed', 2],
    ])
    expect(resultsSaid(results)).toBe('The last 3: 2 passed, 1 failed. Latest: “red first” (push) passed.')
    expect(resultsSaid([])).toBe('No results yet.')
  })
})

describe('the page at each size', () => {
  for (const width of [200, 280, 380]) {
    test(`a short container ${width} px wide: the three tiles, each chart with its sentence, and no run rows`, async () => {
      const { api } = fakeApi(RUNS)
      render(<Screen host={host()} api={api} now={() => 5000} box={{ width, height: 200 }} />)
      await settle()
      expect(screen.getByTestId('tile-queue-value').textContent).toBe('1 waiting')
      expect(within(screen.getByTestId('tile-queue')).getByText('1/2 running')).toBeTruthy()
      expect(within(screen.getByTestId('tile-queue')).getByRole('heading').textContent).toBe('Waiting')
      expect(screen.queryByTestId('tile-results')).toBeNull()
      expect(screen.getByTestId('tile-load-value').textContent).toBe('30%')
      const pictures = screen.getAllByRole('img')
      expect(pictures.map((one) => one.getAttribute('aria-label'))).toEqual([
        '1 waiting, 1 of 2 running. Change runs at once…',
        'Whole computer: 30% busy, 3.6 of 12 cores busy, measured every 2 s while this page is open. Busiest core: 1 at 30%. Keep 30% of the computer free; a run starts while its own cores are free on top of that (3.6 of 12 cores). Over the last 2 min it went from 20% to 38% busy. Change what is kept free…',
      ])
      expect(document.querySelectorAll('[data-run]')).toHaveLength(0)
      expect(screen.queryByTestId('machine')).toBeNull()
    })
  }

  test('a narrow container: one line per run, which opens its drawer; the drawer cancels a running run', async () => {
    const { api, said } = fakeApi(RUNS)
    render(<Screen host={host()} api={api} now={() => 5000} box={{ width: 280, height: 600 }} />)
    await settle()
    expect(document.querySelectorAll('[data-run]')).toHaveLength(5)
    /* No row buttons, no kind badge, no long sentences: the line and its drawer. */
    expect(screen.queryByRole('button', { name: /^Cancel/ })).toBeNull()
    expect(document.body.textContent).not.toContain('From pre-push hook')
    fireEvent.click(screen.getByRole('button', { name: '“unit”: Running. Details and output' }))
    await settle()
    const drawer = screen.getByTestId('drawer')
    expect(drawer.getAttribute('data-run')).toBe('u1')
    fireEvent.click(within(drawer).getByRole('button', { name: 'Cancel “unit”' }))
    await settle()
    expect(said).toEqual(['cancel u1'])
  })

  test('rows: buttons and output, one short line each; full: where it came from and the machine\'s limits', async () => {
    const { api } = fakeApi(RUNS)
    const rows = render(<Screen host={host()} api={api} now={() => 5000} box={{ width: 400, height: 450 }} />)
    await settle()
    expect(screen.getByRole('button', { name: 'Cancel “unit”' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Output of / })).toHaveLength(4)
    expect(document.body.textContent).not.toContain('From pre-push hook')
    expect(screen.queryByTestId('machine')).toBeNull()
    rows.unmount()
    render(<Screen host={host()} api={api} now={() => 5000} box={{ width: 700, height: 700 }} />)
    await settle()
    expect(document.body.textContent).toContain('From pre-push hook')
    expect(screen.getByTestId('machine')).toBeTruthy()
  })

  test('too few free cores says why the next run waits, in words, on a warning icon', async () => {
    const { api } = fakeApi(RUNS, machine, [aPoint(45)])
    render(<Screen host={host()} api={api} now={() => 5000} box={{ width: 200, height: 200 }} />)
    await settle()
    /* An icon on the title row, its sentence its name and tooltip: never a line under the title. */
    expect(within(screen.getByTestId('tile-load-head')).getByRole('button', { name: 'Warning: 1 core free, needs 2' })).toBeTruthy()
    expect(screen.getByTestId('tile-load-sub').textContent).not.toContain('needs 2')
  })
  test('labelled Whole computer, with its numbers in cores and its window', async () => {
    const { api } = fakeApi([], machine, POINTS)
    render(<Screen host={host()} api={api} now={() => 5000} box={{ width: 380, height: 200 }} />)
    await settle()
    const tile = screen.getByTestId('tile-load')
    expect(tile.getAttribute('aria-label')).toBe('Whole computer CPU')
    expect(within(tile).getByText('Whole computer')).toBeTruthy()
    expect(screen.getByTestId('tile-load-value').textContent).toBe('30%')
    expect(tile.textContent).toContain('3.6 of 12 cores busy · every 2 s')
  })
})

describe('no result asks for the person', () => {
  test('a failure and a pass that was expected to fail have no border, no "needs your attention", no Mark as seen', async () => {
    const { api } = fakeApi(RUNS)
    render(<Screen host={host()} api={api} now={() => 5000} />)
    await settle()
    expect(document.body.textContent).not.toMatch(/needs? your attention|Mark (all )?(as )?seen/i)
    expect(screen.queryAllByRole('button', { name: /seen/i })).toHaveLength(0)
    expect(document.querySelector('[data-needs]')).toBeNull()
    expect(document.querySelector('.border-attention')).toBeNull()
    /* The page still says how each run came out. */
    const finished = screen.getByRole('region', { name: 'Finished' })
    expect(finished.textContent).toContain('Failed (exit 3)')
    expect(finished.textContent).toContain('expected to fail')
  })
})

/*
 * The tiles in one narrow column (Test runs 0.9.0, tidied in 0.9.1): no cards, a hairline between
 * tiles, title, words and number on one row in one column with the plot edge to edge under it,
 * sparklines under 260 px and axes from there, and a solid tooltip of three short lines outside the
 * plot — by pointer, finger or keyboard.
 */

describe('the tiles\' layout at each width', () => {
  test('one column of sparklines under 260 px, axes and a taller plot from there, two columns of sparklines from 360', () => {
    expect(tileLayout(200)).toEqual({ columns: 1, tile: 200, axes: false, plot: SPARK_HEIGHT, compact: true })
    expect(tileLayout(240)).toEqual({ columns: 1, tile: 240, axes: false, plot: SPARK_HEIGHT, compact: true })
    expect(tileLayout(280)).toEqual({ columns: 1, tile: 280, axes: true, plot: AXES_HEIGHT, compact: true })
    expect(tileLayout(320)).toEqual({ columns: 1, tile: 320, axes: true, plot: AXES_HEIGHT, compact: true })
    /* Two columns, 1 px apart. */
    expect(tileLayout(400)).toEqual({ columns: 2, tile: 199, axes: false, plot: SPARK_HEIGHT, compact: false })
    expect(tileLayout(null)).toEqual({ columns: 1, tile: null, axes: false, plot: SPARK_HEIGHT, compact: true })
  })
  test('one column stands no taller than it needs: 157 px at 240 (two tiles)', () => {
    /* Two rows of 6 + 20 + 2 + 44 + 6, and a hairline. */
    expect(columnHeight(tileLayout(240))).toBe(157)
    expect(columnHeight(tileLayout(200))).toBe(157)
    expect(columnHeight(tileLayout(280))).toBe(2 * (6 + 20 + 2 + 72 + 6) + 1)
  })
  test('a pointer picks the nearest point of a line and the bar it is over, inside the plot', () => {
    expect(indexAt(95, 200, 6, 'line')).toBe(2)
    expect(indexAt(500, 200, 6, 'line')).toBe(5)
    expect(indexAt(120, 200, 4, 'bar')).toBe(2)
    expect(indexAt(-3, 200, 4, 'bar')).toBe(0)
    expect(indexAt(10, 0, 4, 'bar')).toBeNull()
  })
  test('the tooltip sits outside the plot: above when it fits, else below', () => {
    expect(tipSide(80, 60)).toBe('above')
    expect(tipSide(30, 60)).toBe('below')
    expect(tipSide(0, 0)).toBe('below')
  })
  test('the tooltip leans away from the edge; the keys move along it; an axis top is round', () => {
    expect([tipAlign(0, 6), tipAlign(3, 6), tipAlign(5, 6)]).toEqual(['start', 'center', 'end'])
    expect([stepped('ArrowLeft', null, 6), stepped('ArrowLeft', 3, 6), stepped('ArrowRight', 5, 6), stepped('Home', 3, 6), stepped('End', 0, 6), stepped('Escape', 2, 6), stepped('x', 2, 6)]).toEqual([5, 2, 5, 0, 5, null, undefined])
    expect([niceTop(2), niceTop(9.9), niceTop(0)]).toEqual([2, 10, 1])
  })
})

describe('what each tooltip says', () => {
  test('the queue: how many were waiting, and the running of the most at once', () => {
    expect(queueTip({ at: 60_000, waiting: 2, running: 1 }, 2)).toEqual({ value: '2 waiting', detail: '1 / 2 running', note: clock(60_000) })
    expect(queueTip({ at: 60_000, waiting: 3, running: 2 }, 2).detail).toBe('2 / 2 running: full')
    expect(queueTip({ at: 60_000, waiting: 0, running: 1 }, 2).value).toBe('None waiting')
  })
  test('the whole computer at a point: in percent and cores, its busiest core, and its window', () => {
    expect(cpuTip(aPoint(62))).toEqual({ value: '38% · 4.6 of 12 cores', detail: 'Busiest core 1: 38%', note: `${clock(60_000)} · over 2 s` })
  })
  test('every tooltip is three short lines at most, however large the figures and long the labels', () => {
    const tips: Tip[] = [
      queueTip({ at: 60_000, waiting: 120, running: 12 }, 12),
      queueTip({ at: 60_000, waiting: 0, running: 0 }, 128),
      cpuTip(aPoint(0, { cores: Array.from({ length: 128 }, () => 100), span: 12_345 })),
      cpuTip(aPoint(100)),
    ]
    for (const one of tips) {
      const lines = tipLines(one)
      expect(lines.length).toBeGreaterThan(0)
      expect(lines.length).toBeLessThanOrEqual(3)
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(TIP_LINE_MAX)
    }
    expect(clip('A'.repeat(40))).toHaveLength(TIP_LINE_MAX)
  })
})

describe('the tiles drawn at each width', () => {
  for (const [width, axes, height] of [
    [200, false, SPARK_HEIGHT],
    [240, false, SPARK_HEIGHT],
    [280, true, AXES_HEIGHT],
    [320, true, AXES_HEIGHT],
  ] as const) {
    test(`${width} px: title, words and number on one row, then a plot ${height} px tall edge to edge${axes ? ', with axes' : ', a sparkline'}`, async () => {
      const { api } = fakeApi(RUNS)
      render(<Screen host={host()} api={api} now={() => 5000} box={{ width, height: 600 }} />)
      await settle()
      expect(screen.getByTestId('glance').getAttribute('data-axes')).toBe(String(axes))
      expect(screen.getByTestId('glance').getAttribute('data-compact')).toBe('true')
      for (const id of ['tile-queue', 'tile-load']) {
        const [head, plot, more] = [...screen.getByTestId(id).children] as HTMLElement[]
        expect(head?.getAttribute('data-testid')).toBe(`${id}-head`)
        const [title, sub, value] = [...head!.children] as HTMLElement[]
        /* The Whole computer's title stands with the slot for its notice's icon (test/notice.test.tsx). */
        expect(id === 'tile-load' ? title?.firstElementChild?.tagName : title?.tagName).toBe('H2')
        expect(sub?.className).toContain('truncate')
        expect(sub?.getAttribute('title')).toBe(sub?.textContent ?? '')
        expect(value?.getAttribute('data-testid')).toBe(`${id}-value`)
        expect(plot?.getAttribute('data-testid')).toBe(`${id}-plot`)
        expect(plot?.style.height).toBe(`${height}px`)
        expect(plot?.style.marginInline).toBe(`-${PAD_X}px`)
        expect(more).toBeUndefined()
      }
    })
  }

  test('no cards: no border, background card or gap of a tile’s own, a hairline between, tight padding; side by side the words go under the title', async () => {
    const { api } = fakeApi(RUNS)
    const one = render(<Screen host={host()} api={api} now={() => 5000} box={{ width: 240, height: 600 }} />)
    await settle()
    const glance = screen.getByTestId('glance')
    expect(glance.className).toContain('gap-px')
    expect(glance.className).toContain('bg-border')
    for (const tile of [...glance.children] as HTMLElement[]) {
      expect(tile.className).not.toMatch(/\bborder\b|bg-card|rounded/)
      expect(tile.className).toContain('bg-background')
      expect(tile.style.padding).toBe(`${PAD_Y}px ${PAD_X}px`)
    }
    one.unmount()
    render(<Screen host={host()} api={api} now={() => 5000} box={{ width: 700, height: 700 }} />)
    await settle()
    expect(screen.getByTestId('glance').getAttribute('data-compact')).toBe('false')
    const [head, sub, plot] = [...screen.getByTestId('tile-queue').children] as HTMLElement[]
    expect(head?.getAttribute('data-testid')).toBe('tile-queue-head')
    expect(sub?.className).toContain('truncate')
    expect(plot?.getAttribute('data-testid')).toBe('tile-queue-plot')
  })

  test('Tab to a chart shows its latest point; the arrows move along; Escape and leaving close it', async () => {
    const { api } = fakeApi(RUNS)
    render(<Screen host={host()} api={api} now={() => 5000} box={{ width: 240, height: 600 }} />)
    await settle()
    const plot = (id: string) => within(screen.getByTestId(`${id}-plot`)).getByRole('img')
    const tip = (id: string) => screen.getByTestId(`${id}-tip`)
    const queue = plot('tile-queue')
    expect(queue.tabIndex).toBe(0)
    expect(tip('tile-queue').textContent).toBe('')
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(queue)
    expect(tip('tile-queue').textContent).toBe(`1 waiting1 / 2 running${clock(5000)}Change runs at once…`)
    /* Solid, 12 px, a strong border and a shadow, wrapped within a width, outside the plot. */
    const shown = tip('tile-queue')
    for (const one of ['bg-popover', 'text-xs', 'border-foreground/25', 'shadow-lg', 'break-words', 'max-w-[min(15rem,calc(100%-8px))]']) expect(shown.className).toContain(one)
    /* Never see-through: no opacity, no popover colour with an alpha. */
    expect(shown.className).not.toMatch(/opacity|bg-popover\//)
    expect(shown.getAttribute('data-side')).toBe('below')
    expect(shown.style.top).toBe('calc(100% + 4px)')
    expect((shown.firstElementChild as HTMLElement).className).toContain('font-semibold')
    /* Its three lines, and under a rule what pressing the chart does. */
    expect(shown.children).toHaveLength(4)
    expect(shown.lastElementChild!.textContent).toBe('Change runs at once…')
    expect(queue.getAttribute('aria-describedby')).toBe(tip('tile-queue').id)
    expect(tip('tile-queue').getAttribute('aria-live')).toBe('polite')
    fireEvent.keyDown(queue, { key: 'Escape' })
    expect(tip('tile-queue').textContent).toBe('')
    fireEvent.focus(plot('tile-load'))
    expect(tip('tile-load').textContent).toBe(`30% · 3.6 of 12 coresBusiest core 1: 30%${clock(120_000)} · over 2 sChange what is kept free…`)
    fireEvent.keyDown(plot('tile-load'), { key: 'ArrowLeft' })
    expect(tip('tile-load').textContent).toContain('38% · 4.6 of 12 cores')
    fireEvent.keyDown(plot('tile-queue'), { key: 'Home' })
    expect(tip('tile-queue').textContent).toBe(`None waiting0 / 2 running${clock(5000 - 30 * 60_000)}Change runs at once…`)
    fireEvent.blur(plot('tile-queue'))
    expect(tip('tile-queue').textContent).toBe('')
  })
})

describe('one chart tooltip, and only while it is wanted (Test runs 0.9.2)', () => {
  beforeEach(resetTips)

  const draw = async () => {
    const { api } = fakeApi(RUNS)
    render(<Screen host={host()} api={api} now={() => 5000} box={{ width: 240, height: 600 }} />)
    await settle()
  }
  const plotOf = (id: string) => {
    const el = within(screen.getByTestId(`${id}-plot`)).getByRole('img')
    el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 200, bottom: 40, width: 200, height: 40, x: 0, y: 0, toJSON: () => ({}) })
    return el
  }
  const tip = (id: string) => screen.getByTestId(`${id}-tip`).textContent
  const hover = (el: HTMLElement) => fireEvent.pointerMove(el, { pointerType: 'mouse', clientX: 100, clientY: 20 })

  test('leaving the plot hides it', async () => {
    await draw()
    const queue = plotOf('tile-queue')
    hover(queue)
    expect(tip('tile-queue')).not.toBe('')
    fireEvent.pointerLeave(queue, { pointerType: 'mouse' })
    expect(tip('tile-queue')).toBe('')
  })

  test('the pointer leaving the page (the module) hides it', async () => {
    await draw()
    const queue = plotOf('tile-queue')
    hover(queue)
    act(() => void document.documentElement.dispatchEvent(new MouseEvent('mouseleave')))
    expect(tip('tile-queue')).toBe('')
    hover(queue)
    expect(tip('tile-queue')).not.toBe('')
    act(() => void document.dispatchEvent(new PointerEvent('pointerout', { pointerType: 'mouse', relatedTarget: null })))
    expect(tip('tile-queue')).toBe('')
  })

  test('the window losing focus, the page hidden, a scroll, a resize and Escape each hide it', async () => {
    await draw()
    const queue = plotOf('tile-queue')
    const aways = [
      () => window.dispatchEvent(new Event('blur')),
      () => window.dispatchEvent(new Event('scroll')),
      () => window.dispatchEvent(new Event('resize')),
      () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
    ]
    for (const away of aways) {
      hover(queue)
      expect(tip('tile-queue')).not.toBe('')
      act(() => void away())
      expect(tip('tile-queue')).toBe('')
    }
  })

  test('showing a second hides the first: never every chart at once', async () => {
    await draw()
    hover(plotOf('tile-queue'))
    hover(plotOf('tile-load'))
    expect(tip('tile-load')).not.toBe('')
    expect(tip('tile-queue')).toBe('')
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(plotOf('tile-load'))
    fireEvent.focus(plotOf('tile-queue'))
    expect(tip('tile-load')).toBe('')
    expect(tip('tile-queue')).not.toBe('')
  })

  test('a click that focuses a chart leaves no tooltip once the pointer goes', async () => {
    await draw()
    const queue = plotOf('tile-queue')
    fireEvent.pointerDown(queue, { pointerType: 'mouse', clientX: 100, clientY: 20 })
    fireEvent.focus(queue)
    expect(tip('tile-queue')).not.toBe('')
    fireEvent.pointerLeave(queue, { pointerType: 'mouse' })
    expect(tip('tile-queue')).toBe('')
    fireEvent.blur(queue)
    fireEvent.focus(queue)
    expect(tip('tile-queue')).toBe('')
  })

  test('keyboard focus still shows it, and blur hides it', async () => {
    await draw()
    const queue = plotOf('tile-queue')
    fireEvent.pointerDown(document.body, { pointerType: 'mouse' })
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(queue)
    expect(tip('tile-queue')).toBe(`1 waiting1 / 2 running${clock(5000)}Change runs at once…`)
    fireEvent.blur(queue)
    expect(tip('tile-queue')).toBe('')
  })

  test('a tap shows it; a tap elsewhere or the time hides it', async () => {
    await draw()
    jest.useFakeTimers()
    try {
      const queue = plotOf('tile-queue')
      fireEvent.pointerDown(queue, { pointerType: 'touch', clientX: 100, clientY: 20 })
      fireEvent.pointerLeave(queue, { pointerType: 'touch' })
      expect(tip('tile-queue')).not.toBe('')
      fireEvent.pointerDown(document.body, { pointerType: 'touch' })
      expect(tip('tile-queue')).toBe('')
      fireEvent.pointerDown(queue, { pointerType: 'touch', clientX: 100, clientY: 20 })
      expect(tip('tile-queue')).not.toBe('')
      act(() => void jest.advanceTimersByTime(TOUCH_MS + 1))
      expect(tip('tile-queue')).toBe('')
    } finally {
      jest.useRealTimers()
    }
  })
})
