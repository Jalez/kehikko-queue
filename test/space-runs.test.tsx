import { afterEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { CONTENT_SPACES, CONTENT_SPACES_EVERYWHERE, NEWS_FOR_METHOD, spacesRunsResult, type SpacesRunsResult } from 'kehikot-module-protocol'

import { Screen } from '../src/app.tsx'
import { Glance } from '../src/components/glance.tsx'
import { clockOf, countSaid, projectNames, runSaid, SPACE_RUNS_TOPICS, spaceRunsCarried, spaceRunsChartSaid, spaceRunsKept, spaceRunsOf, spaceRunsPoint, spaceRunsTip, unqueueSaid, waitingSaid, waitsSaid } from '../src/space-runs.ts'
import { clock, THREE_FROM, tileLayout } from '../src/glance.ts'
import { KEPT_MS } from '../queue/busy.ts'
import type { Host } from '../src/wire/use-kehikot.ts'
import { aPoint, streams } from './streams.ts'
import { aRun } from './inbox.test.ts'
import { DECLARED as MANIFEST } from '../manifest.ts'

/*
 * Space runs (protocol 2.161.0): what the open project's spaces started, at work and waiting, read from the host with
 * `spaces.runs` and again only on its news; a waiting start cancelled with `spaces.unqueue` on the person's press only.
 * Kehikot's own answer is built elsewhere, so every answer here is made by the protocol's schema.
 */

afterEach(cleanup)

const SINCE = '2026-12-10T09:55:00.000Z'

/** An answer as the protocol's schema makes it: every project at once (2.168.0), each run marked with its project. */
const ANSWER: SpacesRunsResult = spacesRunsResult.parse({
  runs: [{ id: 'r1', space: ['auth', 'login'], title: 'Login form', module: 'kehikot.claude', session: '9186314e-8c95-472e', since: SINCE, by: { module: null }, project: 'project-alpha' }],
  waiting: [
    {
      id: 'w1',
      space: ['auth', 'signup'],
      title: 'Sign-up flow',
      queue: ['auth'],
      place: 1,
      since: SINCE,
      waits: { limit: 'at-work', count: 7, of: 7 },
      by: { module: 'kehikot.claude', session: 's2', space: ['auth'], name: 'Claude Code' },
      project: 'project-beta',
    },
  ],
  limits: { atWork: 7, startsAnHour: 20, depth: 3, queued: 10 },
  projects: [
    { id: 'project-alpha', name: 'Thesis', limits: { atWork: 7, startsAnHour: 20, depth: 3, queued: 10 } },
    { id: 'project-beta', name: 'Website', limits: { atWork: 2, startsAnHour: 20, depth: 3, queued: 10 } },
  ],
})
/** The same from a host before 2.168.0: the open project's, no marks, no projects. */
const ONE_PROJECT: SpacesRunsResult = spacesRunsResult.parse({ ...ANSWER, runs: ANSWER.runs.map(({ project: _p, ...run }) => run), waiting: ANSWER.waiting.map(({ project: _p, ...one }) => one), projects: undefined })

describe('what Space runs says', () => {
  test('why a start waits: the full limit and how full', () => {
    expect(waitsSaid({ limit: 'at-work', count: 7, of: 7 })).toBe('at-work limit full · 7 of 7')
    expect(waitsSaid({ limit: 'starts-an-hour', count: 20, of: 20 })).toBe('hourly start limit full · 20 of 20')
    expect(waitsSaid({ limit: 'depth', count: 4, of: 3 })).toBe('depth limit full · 4 of 3')
  })

  test('a run at work: its title, then its project, space, conversation and since when', () => {
    expect(runSaid(ANSWER.runs[0]!, projectNames(ANSWER))).toEqual({ title: 'Login form', detail: `Thesis · auth › login · claude · 9186314e · since ${clockOf(SINCE)}` })
    /* From a host before 2.168.0: no project to say. */
    expect(runSaid(ONE_PROJECT.runs[0]!, projectNames(ONE_PROJECT)).detail).toBe(`auth › login · claude · 9186314e · since ${clockOf(SINCE)}`)
    expect(runSaid({ ...ANSWER.runs[0]!, session: null, title: '' })).toEqual({ title: 'auth › login', detail: `auth › login · claude · starting · since ${clockOf(SINCE)}` })
  })

  test('a start waiting: its place, title, why, project and since when, and who queued it', () => {
    expect(waitingSaid(ANSWER.waiting[0]!, projectNames(ANSWER))).toEqual({
      place: '#1',
      title: 'Sign-up flow',
      why: 'at-work limit full · 7 of 7',
      detail: `Website · auth › signup · queued by Claude Code in auth · since ${clockOf(SINCE)}`,
    })
    expect(waitingSaid({ ...ANSWER.waiting[0]!, by: { module: null, session: null, space: null, name: '' } }).detail).toContain('queued by you')
    expect(countSaid(ANSWER)).toBe('1 at work, 1 waiting')
  })

  test('only an answer the protocol accepts is drawn; a cancel says only a no', () => {
    expect(spaceRunsOf(ANSWER)).toEqual(ANSWER)
    expect(spaceRunsOf({})).toBeNull()
    expect(spaceRunsOf({ runs: [], waiting: [], limits: { atWork: 0 } })).toBeNull()
    expect(unqueueSaid({ outcome: 'changed' })).toBeNull()
    expect(unqueueSaid({ outcome: 'unchanged' })).toBeNull()
    expect(unqueueSaid({ outcome: 'declined', why: 'Nothing was cancelled.' })).toBe('Nothing was cancelled.')
    expect(unqueueSaid({ outcome: 'declined' })).toBe('Kehikot did not say whether that start was cancelled.')
  })

  test('the manifest asks for what it calls, and follows the news', () => {
    expect(MANIFEST.declares.uses).toEqual(expect.arrayContaining(['spaces:read', 'spaces:links']))
    expect(MANIFEST.reacts).toContain('content')
    expect(NEWS_FOR_METHOD['spaces.runs']).toBe(CONTENT_SPACES)
    /* Every project's news first; the open project's for a host before 2.168.0. */
    expect(SPACE_RUNS_TOPICS).toEqual([CONTENT_SPACES_EVERYWHERE, CONTENT_SPACES])
  })
})

/** A host whose `request` records every call and answers `spaces.runs` with `answer`. */
function hostWith(answer: unknown = ANSWER, over: Partial<Host> = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const host: Host = {
    where: 'hosted',
    project: 'p',
    projectPath: '/p',
    projectId: null,
    epic: 'queue',
    parts: [],
    theme: 'light',
    header: () => {},
    activity: () => {},
    picked: [],
    visible: true,
    context: null,
    request: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params })
      if (method === 'spaces.runs') return answer
      if (method === 'spaces.unqueue') return { outcome: 'declined', why: 'Not now.' }
      return {}
    },
    ...over,
  }
  return { host, calls }
}

const api = () => ({
  ...streams([aPoint(62)]).api,
  runs: async () => ({ runs: [aRun({ state: 'running' })], machine: { cores: 12, most: 2, idleAbove: 15, waitMinutes: 10 } }),
  output: async () => ({ text: '', next: 0, size: 0 }),
  cancel: async () => ({ runs: [], machine: { cores: 12, most: 2, idleAbove: 15, waitMinutes: 10 } }),
  move: async () => ({ runs: [], machine: { cores: 12, most: 2, idleAbove: 15, waitMinutes: 10 } }),
  release: async () => ({ runs: [], machine: { cores: 12, most: 2, idleAbove: 15, waitMinutes: 10 } }),
})

const settle = (ms = 30) => act(async () => {
  await new Promise((done) => setTimeout(done, ms))
})
const reads = (calls: Array<{ method: string }>) => calls.filter((one) => one.method === 'spaces.runs').length
const news = (at: string) => ({ content: [{ source: CONTENT_SPACES, epic: null, at }] }) as unknown as Host['context']

describe('the Space runs section', () => {
  test('shows what is at work and what waits, and why', async () => {
    const { host } = hostWith()
    render(<Screen host={host} api={api()} now={() => Date.parse(SINCE)} box={{ width: 600, height: 800 }} />)
    await settle()
    const section = screen.getByRole('region', { name: 'Space runs' })
    expect(within(section).getByRole('heading').textContent).toBe('Space runs (1 at work, 1 waiting)')
    expect(section.textContent).toContain('Login form')
    expect(section.textContent).toContain('auth › login · claude · 9186314e')
    expect(section.textContent).toContain('#1')
    expect(section.textContent).toContain('Sign-up flow')
    expect(within(section).getByTestId('space-waits').textContent).toBe('at-work limit full · 7 of 7')
  })

  test('reads once, then only on news of spaces: never on a clock, not for other news', async () => {
    const { host, calls } = hostWith()
    const view = render(<Screen host={host} api={api()} box={{ width: 600, height: 800 }} />)
    await settle()
    expect(reads(calls)).toBe(1)
    /* Time passes with no news: no read. */
    await settle(200)
    expect(reads(calls)).toBe(1)
    /* News of something else: no read. */
    view.rerender(<Screen host={{ ...host, context: { content: [{ source: 'kehikot.notes', epic: null, at: '2026-12-10T10:00:00.000Z' }] } as unknown as Host['context'] }} api={api()} box={{ width: 600, height: 800 }} />)
    await settle(120)
    expect(reads(calls)).toBe(1)
    /* News of spaces, then more of it: one read for each move. */
    view.rerender(<Screen host={{ ...host, context: news('2026-12-10T10:01:00.000Z') }} api={api()} box={{ width: 600, height: 800 }} />)
    await settle(120)
    expect(reads(calls)).toBe(2)
    view.rerender(<Screen host={{ ...host, context: news('2026-12-10T10:02:00.000Z') }} api={api()} box={{ width: 600, height: 800 }} />)
    await settle(120)
    expect(reads(calls)).toBe(3)
  })

  test('a host that says every project\'s runs: idle while only the open project\'s spaces move, read when the runs move', async () => {
    const both = (spaces: string, runs: string) =>
      ({ content: [{ source: CONTENT_SPACES, epic: null, at: spaces }, { source: CONTENT_SPACES_EVERYWHERE, epic: null, at: runs }] }) as unknown as Host['context']
    const { host, calls } = hostWith(ANSWER, { context: both('2026-12-10T10:00:00.000Z', '2026-12-10T10:00:00.000Z') })
    const view = render(<Screen host={host} api={api()} box={{ width: 600, height: 800 }} />)
    await settle()
    const before = reads(calls)
    /* Ten moves of the open project's spaces (Inbox turns, a tree edit) with the runs news still: not one read. */
    for (let minute = 1; minute <= 10; minute++) {
      view.rerender(<Screen host={{ ...host, context: both(`2026-12-10T10:${String(minute).padStart(2, '0')}:00.000Z`, '2026-12-10T10:00:00.000Z') }} api={api()} box={{ width: 600, height: 800 }} />)
      await settle(60)
    }
    expect(reads(calls) - before).toBe(0)
    /* The runs moved: read once, and what it answers is drawn. */
    view.rerender(<Screen host={{ ...host, context: both('2026-12-10T10:10:00.000Z', '2026-12-10T10:11:00.000Z') }} api={api()} box={{ width: 600, height: 800 }} />)
    await settle(120)
    expect(reads(calls) - before).toBe(1)
    expect(screen.getByRole('region', { name: 'Space runs' }).textContent).toContain('Login form')
  })

  test('Cancel sends spaces.unqueue for that start on the press, and only then; a no is said', async () => {
    const { host, calls } = hostWith()
    render(<Screen host={host} api={api()} box={{ width: 600, height: 800 }} />)
    await settle()
    expect(calls.some((one) => one.method === 'spaces.unqueue')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the waiting start “Sign-up flow”' }))
    await settle()
    expect(calls.filter((one) => one.method === 'spaces.unqueue')).toEqual([{ method: 'spaces.unqueue', params: { id: 'w1' } }])
    expect(screen.getByTestId('jump-said').textContent).toBe('Not now.')
  })

  test('nothing at work or waiting, an older host, or outside a host: no section and no noise', async () => {
    for (const [answer, over] of [
      [{ runs: [], waiting: [], limits: ANSWER.limits, projects: [] }, {}],
      [{ error: 'unknown method' }, {}],
      [ANSWER, { where: 'unhosted' as const }],
    ] as const) {
      const { host, calls } = hostWith(answer, over)
      render(<Screen host={host} api={api()} box={{ width: 600, height: 800 }} />)
      await settle()
      expect(screen.queryByTestId('space-runs')).toBeNull()
      if (over && 'where' in over) expect(reads(calls)).toBe(0)
      cleanup()
    }
  })

  test('every project, asked as such: with no project open too, each run labelled with its project', async () => {
    const { host, calls } = hostWith(ANSWER, { projectPath: '', project: '' })
    render(<Screen host={host} api={api()} box={{ width: 600, height: 800 }} />)
    await settle()
    expect(calls.find((one) => one.method === 'spaces.runs')?.params).toEqual({ everywhere: true })
    const section = screen.getByRole('region', { name: 'Space runs' })
    expect(section.textContent).toContain('Thesis · auth › login')
    expect(section.textContent).toContain('Website · auth › signup')
  })
})

describe('the Space runs chart: points only from reads on news and the sampler’s tick', () => {
  const at = (atWork: number, waiting: number, when: number) => ({ at: when, atWork, waiting, projects: [{ name: 'Thesis', atWork, limit: 7 }] })

  test('a read is one point: at work and waiting in all, and each project against its own limit', () => {
    expect(spaceRunsPoint(ANSWER, 1000)).toEqual({ at: 1000, atWork: 1, waiting: 1, projects: [{ name: 'Thesis', atWork: 1, limit: 7 }, { name: 'Website', atWork: 0, limit: 2 }] })
    /* A host before 2.168.0: the open project's, as one. */
    expect(spaceRunsPoint(ONE_PROJECT, 1000).projects).toEqual([{ name: 'This project', atWork: 1, limit: 7 }])
  })

  test('kept over the Whole computer chart’s window, oldest first, never two at one time', () => {
    const kept = spaceRunsKept([at(1, 0, 0), at(2, 0, 100_000), at(3, 1, 200_000)], at(4, 2, 200_000 + KEPT_MS - 50_000))
    expect(kept.map((one) => one.atWork)).toEqual([3, 4])
    expect(spaceRunsKept([at(1, 0, 5000)], at(2, 0, 5000))).toEqual([at(2, 0, 5000)])
  })

  test('the sampler’s tick carries the last point forward; with no read yet, or an older tick, nothing is added', () => {
    expect(spaceRunsCarried([at(2, 1, 1000)], 3000)).toEqual([at(2, 1, 1000), at(2, 1, 3000)])
    expect(spaceRunsCarried([], 3000)).toEqual([])
    expect(spaceRunsCarried([at(2, 1, 5000)], 3000)).toEqual([at(2, 1, 5000)])
  })

  test('its sentence and its tooltip say the numbers in words', () => {
    expect(spaceRunsChartSaid([at(4, 2, 0), at(1, 1, 1000)])).toBe('Space runs: 1 at work and 1 waiting now in 1 project (Thesis 1 of 7). Over the last 5 minutes, at most 4 at work and 2 waiting.')
    expect(spaceRunsTip(at(3, 0, 1000))).toEqual({ value: '3 at work · none waiting', detail: 'Thesis 3 of 7', note: clock(1000) })
    /* No limit line: each project's limit is in the tooltip. */
    expect(spaceRunsTip(spaceRunsPoint(ANSWER, 1000)).detail).toBe('Thesis 1 of 7 · Website 0 of 2')
  })

  test('drawn after the second read on news, beside the list; the sampler’s tick adds a point and asks the host nothing', async () => {
    const played = streams([aPoint(62)])
    const { host, calls } = hostWith()
    const fake = { ...api(), ...played.api }
    let clockNow = 100_000
    const draw = (context: Host['context']) => <Screen host={{ ...host, context }} api={fake} now={() => clockNow} box={{ width: 600, height: 900 }} />
    const view = render(draw(null))
    await settle()
    expect(screen.queryByTestId('tile-space-runs')).toBeNull()
    clockNow = 110_000
    view.rerender(draw(news('2026-12-10T10:01:00.000Z')))
    await settle(120)
    expect(reads(calls)).toBe(2)
    const chart = screen.getByTestId('tile-space-runs')
    /* In the glance row beside the other two charts, not in the list. */
    expect(chart.parentElement?.getAttribute('data-testid')).toBe('glance')
    expect(screen.getByRole('region', { name: 'Space runs' }).contains(chart)).toBe(false)
    expect(within(chart).getByTestId('tile-space-runs-value').textContent).toBe('1 at work')
    expect(within(chart).getByRole('img').getAttribute('aria-label')).toBe(spaceRunsChartSaid([spaceRunsPoint(ANSWER, 100_000), spaceRunsPoint(ANSWER, 110_000)]))
    /* The sampler looks (its own clock, already running for the CPU chart): one more point, no request. */
    act(() => played.point(aPoint(50, { at: 112_000 })))
    await settle()
    expect(reads(calls)).toBe(2)
    expect(within(screen.getByTestId('tile-space-runs')).getByRole('img').getAttribute('aria-label')).toContain('1 at work and 1 waiting now')
  })

  test('nothing at work or waiting now, but some in the window: the section stays, with the chart and "none now"', async () => {
    let answer: unknown = ANSWER
    const { host } = hostWith()
    const asking: Host = { ...host, request: async (method) => (method === 'spaces.runs' ? answer : {}) }
    let clockNow = 100_000
    const draw = (context: Host['context']) => <Screen host={{ ...asking, context }} api={api()} now={() => clockNow} box={{ width: 600, height: 900 }} />
    const view = render(draw(null))
    await settle()
    answer = { ...ANSWER, runs: [], waiting: [] }
    clockNow = 110_000
    view.rerender(draw(news('2026-12-10T10:01:00.000Z')))
    await settle(120)
    expect(screen.getByRole('region', { name: 'Space runs' }).querySelector('h2')!.textContent).toBe('Space runs (none now)')
    expect(screen.getByTestId('tile-space-runs-value').textContent).toBe('0 at work')
  })
})

describe('the Space runs chart sits in the glance row with the other two', () => {
  const at = (atWork: number, waiting: number, when: number) => ({ at: when, atWork, waiting, projects: [{ name: 'Thesis', atWork, limit: 7 }] })
  const machine = { cores: 12, most: 2, idleAbove: 15, waitMinutes: 10 }

  test('three across from 540 px, two with it the whole row under them, one per row narrower; never squeezed', () => {
    expect(tileLayout(600, 3)).toMatchObject({ columns: 3, tile: 199, compact: false })
    expect(tileLayout(400, 3)).toMatchObject({ columns: 2, tile: 199, compact: false })
    expect(tileLayout(356, 3)).toMatchObject({ columns: 1, tile: 356, compact: true })
    expect(tileLayout(176, 3)).toMatchObject({ columns: 1, tile: 176, compact: true, axes: false })
    /* Two tiles are laid out as before. */
    expect(tileLayout(600)).toMatchObject({ columns: 2 })
    expect(THREE_FROM).toBe(540)
  })

  test('its tile is the third in the row, same frame as the others; with fewer than two points, the row has two', () => {
    const points = [aPoint(40, { at: 58_000 }), aPoint(30)]
    const view = render(<Glance runs={[]} machine={machine} points={points} spaceRuns={[at(3, 1, 0), at(1, 1, 60_000)]} now={60_000} width={600} />)
    const row = screen.getByTestId('glance')
    expect([...row.children].map((one) => one.getAttribute('data-testid'))).toEqual(['tile-queue', 'tile-load', 'tile-space-runs'])
    expect(row.className).toContain('@min-[540px]:grid-cols-3')
    const tile = screen.getByTestId('tile-space-runs')
    expect(tile.className).toContain('@min-[360px]:col-span-2')
    expect(tile.className).toContain('@min-[540px]:col-span-1')
    expect(tile.className).toContain('bg-background')
    expect(screen.getByTestId('tile-space-runs-plot').style.height).toBe(screen.getByTestId('tile-load-plot').style.height)
    view.rerender(<Glance runs={[]} machine={machine} points={points} spaceRuns={[at(1, 1, 0)]} now={60_000} width={600} />)
    expect(screen.queryByTestId('tile-space-runs')).toBeNull()
    expect(screen.getByTestId('glance').className).not.toContain('grid-cols-3')
  })
})
