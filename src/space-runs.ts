import { CONTENT_SPACES, newsStamp, spacesRunsResult, spacesUnqueueResult, type SpaceRun, type SpaceRunWaits, type SpacesRunsResult, type SpaceWaiting } from 'kehikot-module-protocol'
import { KEPT_MS } from '../queue/busy.ts'
import { clock, type Tip } from './glance.ts'

/**
 * Space runs (protocol 2.161.0): the runs that the open project's spaces started, at work and waiting for one of the
 * person's limits, as the host's orchestration holds them. Pure: the page draws it, the tests read it.
 *
 * The host is the one writer of these runs, their queues and limits; Queue only reads them (`spaces.runs`, filed under
 * `spaces:read`) and re-reads when the host's news on `CONTENT_SPACES` moves — never on a clock. Cancelling a waiting
 * start (`spaces.unqueue`) is the person's alone: sent on their press, never by an agent, never on its own.
 */

/** The news a Space runs read follows: the host moves it whenever a start is queued, started, cancelled or refused, a run ends, or a limit changes. */
export const SPACE_RUNS_TOPICS = [CONTENT_SPACES] as const

/** The print of that news in a context: a new print is a reason to read again. */
export function spaceRunsStamp(context: Parameters<typeof newsStamp>[0]): string {
  return newsStamp(context, { topics: SPACE_RUNS_TOPICS })
}

/** What the host answered, checked against the protocol; null when it is not that (an older host, or a refusal). */
export function spaceRunsOf(answer: unknown): SpacesRunsResult | null {
  const got = spacesRunsResult.safeParse(answer)
  return got.success ? got.data : null
}

/** The words for each of the person's limits a start can wait for. */
export const LIMIT_WORDS: Record<SpaceRunWaits['limit'], string> = {
  'at-work': 'at-work limit',
  'starts-an-hour': 'hourly start limit',
  depth: 'depth limit',
}

/** Why a start waits, said short: "at-work limit full · 7 of 7". */
export function waitsSaid(waits: SpaceRunWaits): string {
  return `${LIMIT_WORDS[waits.limit]} full · ${waits.count} of ${waits.of}`
}

/** The time of an ISO stamp, short: "11:55". */
export function clockOf(at: string): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** A space as its ids say it, root first: "auth › login"; Root for `[]`. */
export function pathSaid(space: readonly string[]): string {
  return space.length ? space.join(' › ') : 'Root'
}

/** An agent module's id said as a name: "kehikot.claude" → "claude". */
const moduleSaid = (id: string): string => id.replace(/^kehikot\./, '')

/** The conversation a run works in: "claude · 9186314e", or "claude · starting" before it has a session. */
export function conversationSaid(run: Pick<SpaceRun, 'module' | 'session'>): string {
  return `${moduleSaid(run.module)} · ${run.session ? run.session.slice(0, 8) : 'starting'}`
}

/** Who queued or started it: "you" for the person, else its conversation's module name and space. */
export function bySaid(by: SpaceRun['by']): string {
  if (by.module === null) return 'you'
  const name = by.name || moduleSaid(by.module)
  return by.space ? `${name} in ${pathSaid(by.space)}` : name
}

/** One run at work, as a line: what, in which conversation, since when. */
export function runSaid(run: SpaceRun): { title: string; detail: string } {
  return { title: run.title || pathSaid(run.space), detail: `${pathSaid(run.space)} · ${conversationSaid(run)} · since ${clockOf(run.since)}` }
}

/** One start waiting, as a line: its place in its queue, what, why, since when. */
export function waitingSaid(one: SpaceWaiting): { place: string; title: string; why: string; detail: string } {
  return {
    place: `#${one.place}`,
    title: one.title || pathSaid(one.space),
    why: waitsSaid(one.waits),
    detail: `${pathSaid(one.space)} · queued by ${bySaid(one.by)} · since ${clockOf(one.since)}`,
  }
}

/** The section's heading count: "2 at work, 3 waiting". */
export function countSaid(runs: SpacesRunsResult): string {
  return [runs.runs.length ? `${runs.runs.length} at work` : '', runs.waiting.length ? `${runs.waiting.length} waiting` : ''].filter(Boolean).join(', ')
}

/** What came of the person's cancel, in words for the page: null when it went, or there was nothing left to cancel. */
export function unqueueSaid(answer: unknown): string | null {
  const got = spacesUnqueueResult.safeParse(answer)
  if (!got.success) return 'Kehikot did not say whether that start was cancelled.'
  return got.data.outcome === 'declined' ? got.data.why : null
}

/* ---- the chart: space runs over time ---- */

/**
 * One point of the Space runs chart: how many runs were at work and how many starts waited at `at`, and the
 * at-work limit then. A point is recorded each time `spaces.runs` is read (which is only on the host's news),
 * and carried forward at the CPU sampler's tick while that already runs: the chart has no clock of its own.
 */
export interface SpaceRunsPoint {
  at: number
  atWork: number
  waiting: number
  limit: number
}

export function spaceRunsPoint(runs: SpacesRunsResult, at: number): SpaceRunsPoint {
  return { at, atWork: runs.runs.length, waiting: runs.waiting.length, limit: runs.limits.atWork }
}

/** `points` with `point` added: oldest first, never two at one time, nothing older than the CPU chart's window (`KEPT_MS`). */
export function spaceRunsKept(points: readonly SpaceRunsPoint[], point: SpaceRunsPoint, keptMs = KEPT_MS): SpaceRunsPoint[] {
  return [...points.filter((one) => one.at < point.at && one.at > point.at - keptMs), point]
}

/** The last point carried to `at` (the sampler's tick): the counts have not changed, or the host would have said. */
export function spaceRunsCarried(points: readonly SpaceRunsPoint[], at: number, keptMs = KEPT_MS): SpaceRunsPoint[] {
  const last = points.at(-1)
  if (!last || at <= last.at) return [...points]
  return spaceRunsKept(points, { ...last, at }, keptMs)
}

/** The chart's sentence: what the image shows, in words. */
export function spaceRunsChartSaid(points: readonly SpaceRunsPoint[]): string {
  const last = points.at(-1)
  if (!last) return 'No space runs read yet.'
  const most = (key: 'atWork' | 'waiting') => Math.max(...points.map((one) => one[key]))
  return `Space runs: ${last.atWork} at work and ${last.waiting} waiting now, of ${last.limit} at once. Over the last ${Math.round(KEPT_MS / 60_000)} minutes, at most ${most('atWork')} at work and ${most('waiting')} waiting.`
}

/** A point's tooltip: at work against the limit, the waiting, and the time. */
export function spaceRunsTip(point: SpaceRunsPoint): Tip {
  return { value: `${point.atWork} of ${point.limit} at work`, detail: point.waiting ? `${point.waiting} waiting` : 'none waiting', note: clock(point.at) }
}
