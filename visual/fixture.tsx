import { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { spacesRunsResult } from 'kehikot-module-protocol'

import './fixture.css'

import type { Point } from '../queue/busy.ts'
import type { RunView } from '../queue/queue.ts'
import { Screen } from '../src/app.tsx'
import type { Api, Machine, Overview } from '../src/wire/api.ts'
import type { Host } from '../src/wire/use-kehikot.ts'

/*
 * The page `shoot.mjs` photographs: Queue's own page, as wide as the window (which is how a container holds
 * it), from made-up figures pushed the way its stream pushes them — no Kehikot, no server, no process of
 * this computer. Query:
 *   ?case=held    a 12-core computer 86% busy, one run waiting for cores ("1 core free, needs 2"), one running; and
 *                 Space runs: one at work, one start waiting for the at-work limit.
 *   ?case=calm    the same computer 30% busy, nothing waiting.
 *   ?case=pressure  as held, at high memory pressure ("memory pressure high, 1 running (at most 1 while it is)"): a warning.
 *   ?case=critical  as held, at critical memory pressure: the critical icon.
 *   ?theme=dark   the `dark` class on <html>, set before the first draw, as the host sets it.
 */

const params = new URLSearchParams(location.search)
const dark = params.get('theme') === 'dark'
document.documentElement.classList.toggle('dark', dark)
document.documentElement.classList.toggle('light', !dark)
const shot = params.get('case') ?? 'held'
const held = shot !== 'calm'
/* The memory pressure of the last look: what the pressure cases are about. */
const lastPressure: Point['pressure'] = shot === 'pressure' ? 'warn' : shot === 'critical' ? 'critical' : 'normal'

const NOW = Date.UTC(2026, 11, 9, 12)
const CORES = 12

/** Five minutes of looks every 2 s: a wave on the cores, busier towards now when a run is held. */
const points: Point[] = Array.from({ length: 150 }, (_, i) => {
  const at = NOW - (149 - i) * 2_000
  const base = held ? 45 + i * 0.28 : 22 + 8 * Math.sin(i / 9)
  const cores = Array.from({ length: CORES }, (_, c) => Math.round(Math.min(100, Math.max(2, base + 30 * Math.sin(i / 7 + c) - c * 2))))
  const busy = cores.reduce((sum, one) => sum + one, 0) / CORES
  return { at, span: 2_000, load: held ? 14.2 : 3.1, idle: Math.round((100 - busy) * 10) / 10, pressure: i === 149 ? lastPressure : 'normal', cores }
})

const machine: Machine = { cores: CORES, most: 2, idleAbove: 15, waitMinutes: 10, perKind: { e2e: 1, typecheck: 1, verify: 2, build: 1, task: 2 }, leasesMost: 3 }

const run = (over: Partial<RunView>): RunView => ({
  id: 'r1',
  label: 'bun test',
  kind: 'verify',
  argv: ['bun', 'test'],
  cwd: '/Users/me/Projects/app',
  project: '/Users/me/Projects/app',
  epic: null,
  refs: [],
  state: 'running',
  queuedAt: NOW - 6 * 60_000,
  startedAt: NOW - 5 * 60_000,
  finishedAt: null,
  exit: null,
  why: null,
  overdue: false,
  pri: 1,
  rank: 1,
  pid: null,
  origin: null,
  idleSince: null,
  position: null,
  waiting: null,
  asker: { via: 'cli', said: 'a shell, in /Users/me/Projects/app', token: null, conversation: null, agent: 'Claude Code', session: '9186314e0000' },
  ...over,
})

const runs: RunView[] = held
  ? [
      run({ id: 'w1', label: 'bun run e2e', kind: 'e2e', state: 'queued', startedAt: null, position: 1, waiting: 'Next: held: 1 core free, needs 2; starts when it eases, or in 7 minutes anyway.' }),
      run({ id: 'u1' }),
      run({ id: 'p1', label: 'tsc --noEmit', kind: 'typecheck', state: 'passed', exit: 0, finishedAt: NOW - 9 * 60_000, startedAt: NOW - 10 * 60_000, queuedAt: NOW - 10 * 60_000 }),
    ]
  : [run({ id: 'p1', label: 'tsc --noEmit', kind: 'typecheck', state: 'passed', exit: 0, finishedAt: NOW - 9 * 60_000, startedAt: NOW - 10 * 60_000, queuedAt: NOW - 10 * 60_000 })]

const overview: Overview = { runs, leases: [], machine }
const api: Api = {
  follow: (on) => {
    on.overview(overview)
    on.points(points)
    return () => {}
  },
  runs: async () => overview,
  output: async () => ({ text: '', next: 0, size: 0 }),
  outputChanges: () => () => {},
  cancel: async () => overview,
  move: async () => overview,
  release: async () => overview,
}

/* Two projects, as the host answers `everywhere` (protocol 2.168.0): each with its own at-work limit. */
const ALPHA = 'project-alpha'
const BETA = 'project-beta'
const PROJECTS = [
  { id: ALPHA, name: 'Thesis', limits: { atWork: 4, startsAnHour: 20, depth: 3, queued: 10 } },
  { id: BETA, name: 'Website', limits: { atWork: 3, startsAnHour: 20, depth: 3, queued: 10 } },
]

const spaceRuns = spacesRunsResult.parse({
  runs: [{ id: 'r1', space: ['auth', 'login'], title: 'Login form', module: 'kehikot.claude', session: '9186314e-8c95', since: new Date(NOW - 12 * 60_000).toISOString(), by: { module: null }, project: ALPHA }],
  waiting: [
    {
      id: 'w1',
      space: ['auth', 'signup'],
      title: 'Sign-up flow with a long title that has to wrap',
      queue: ['auth'],
      place: 1,
      since: new Date(NOW - 3 * 60_000).toISOString(),
      waits: { limit: 'at-work', count: 7, of: 7 },
      by: { module: 'kehikot.claude', session: 's2', space: ['auth'], name: 'Claude Code' },
      project: BETA,
    },
  ],
  limits: { atWork: 7, startsAnHour: 20, depth: 3, queued: 10 },
  projects: PROJECTS,
})

/* At work and waiting at each read, oldest first; the last is the list's own answer (one at work, one waiting). */
const STEPS: Array<[number, number]> = [[2, 0], [4, 1], [6, 3], [7, 5], [7, 6], [5, 2], [3, 1], [1, 1]]
/** When the read `k` was, spread over the CPU chart's five minutes, ending now. */
const stepAt = (k: number) => NOW - (STEPS.length - 1 - k) * 40_000
let shown = 0
let asked = 0
function answerNow() {
  const k = Math.min(asked++, STEPS.length - 1)
  if (k === STEPS.length - 1) return spaceRuns
  const [work, wait] = STEPS[k]!
  return spacesRunsResult.parse({
    runs: Array.from({ length: work }, (_, i) => ({ ...spaceRuns.runs[0], id: `r${i}`, project: i % 2 ? BETA : ALPHA })),
    waiting: Array.from({ length: wait }, (_, i) => ({ ...spaceRuns.waiting[0], id: `w${i}`, place: i + 1 })),
    limits: spaceRuns.limits,
    projects: PROJECTS,
  })
}

const host = {
  where: 'hosted',
  /* A host that draws the header, as Kehikot does: the page draws no control of its own. */
  drawsHeader: true,
  project: 'app',
  projectPath: '/Users/me/Projects/app',
  projectId: null,
  epic: 'queue',
  parts: [],
  theme: dark ? 'dark' : 'light',
  header: () => {},
  activity: () => {},
  /* The held case's project has Space runs (protocol 2.161.0): one at work, one start waiting for the at-work limit. */
  request: async (method: string) => (method === 'spaces.runs' && held ? answerNow() : {}),
  picked: [],
} as unknown as Host

function Page() {
  /* The Space runs chart, from a few reads on news over the window (the held case): each a move of the host's
     spaces news, as Kehikot would send it, ending at the list's own answer. */
  const [read, setRead] = useState(0)
  useEffect(() => {
    if (!held || read >= STEPS.length - 1) return
    const timer = setTimeout(() => setRead((n) => n + 1), 120)
    return () => clearTimeout(timer)
  }, [read])
  shown = read
  const told = useMemo(() => ({ ...host, context: { content: [{ source: 'spaces', epic: null, at: new Date(stepAt(read)).toISOString() }] } }) as unknown as Host, [read])
  return (
    <div data-shot={shot} data-space-reads={read}>
      <Screen host={told} api={api} now={() => stepAt(shown)} />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)
