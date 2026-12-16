import { CONTENT_SPACES, CONTENT_SPACES_EVERYWHERE, newsStamp, spacesRunsResult, spacesUnqueueResult, type SpaceRun, type SpaceRunWaits, type SpacesRunsResult, type SpaceWaiting } from 'kehikot-module-protocol'
import { KEPT_MS } from '../queue/busy.ts'
import { clock, type Tip } from './glance.ts'

/**
 * Space runs (protocol 2.161.0): the runs that spaces started, at work and waiting for one of the person's limits, as
 * the host's orchestration holds them, in EVERY project the host knows (protocol 2.168.0, `everywhere`), as the other
 * charts of the row are the whole computer's. Each run says its project; limits are a project's own, so the chart draws
 * no limit line and its tooltip says each project's. Pure: the page draws it, the tests read it.
 *
 * The host is the one writer of these runs, their queues and limits; Queue only reads them (`spaces.runs`, filed under
 * `spaces:read`) and re-reads when the host's news on them moves (`CONTENT_SPACES_EVERYWHERE` where the host says it, else
 * `CONTENT_SPACES`) — never on a clock. Cancelling a waiting
 * start (`spaces.unqueue`) is the person's alone: sent on their press, never by an agent, never on its own.
 */

/**
 * The news a Space runs read follows: `CONTENT_SPACES_EVERYWHERE`, which the host moves whichever project is open when
 * any project's runs change (2.168.0); and `CONTENT_SPACES`, the open project's, which is all a host before 2.168.0 says.
 */
export const SPACE_RUNS_TOPICS = [CONTENT_SPACES_EVERYWHERE, CONTENT_SPACES] as const

/** What Queue asks: every project at once. A host before 2.168.0 answers the open project's (no `projects`). */
export const SPACE_RUNS_ASKED = { everywhere: true } as const

/** Each project's name by its id, from a machine-wide answer; empty from one project's. */
export function projectNames(runs: SpacesRunsResult): Map<string, string> {
  return new Map((runs.projects ?? []).map((one) => [one.id, one.name || one.id]))
}

/** "Alpha · " before a line of a run of project `id`, when the answer names projects. */
const inProject = (names: ReadonlyMap<string, string>, id: string | undefined): string => (id && names.has(id) ? `${names.get(id)} · ` : '')

/** The print of that news in a context: a new print is a reason to read again. */
export function spaceRunsStamp(context: Parameters<typeof newsStamp>[0]): string {
  return newsStamp(context, { topics: spaceRunsTopicsIn(context) })
}

/**
 * The topics a read follows in a context: every project's alone once the host has said it, since the open project's
 * `CONTENT_SPACES` also moves on every Inbox turn and tree edit, which move no run; both while it has not (a host before
 * 2.168.0, or one that has not moved it since it started), so an older host is still heard.
 */
export function spaceRunsTopicsIn(context: Parameters<typeof newsStamp>[0]): readonly string[] {
  const everywhere = (context?.content ?? []).some((one) => one.source === CONTENT_SPACES_EVERYWHERE)
  return everywhere ? [CONTENT_SPACES_EVERYWHERE] : SPACE_RUNS_TOPICS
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

/** One run at work, as a line: what, in which project and conversation, since when. */
export function runSaid(run: SpaceRun, names: ReadonlyMap<string, string> = new Map()): { title: string; detail: string } {
  return { title: run.title || pathSaid(run.space), detail: `${inProject(names, run.project)}${pathSaid(run.space)} · ${conversationSaid(run)} · since ${clockOf(run.since)}` }
}

/** One start waiting, as a line: its place in its queue, what, why, since when. */
export function waitingSaid(one: SpaceWaiting, names: ReadonlyMap<string, string> = new Map()): { place: string; title: string; why: string; detail: string } {
  return {
    place: `#${one.place}`,
    title: one.title || pathSaid(one.space),
    why: waitsSaid(one.waits),
    detail: `${inProject(names, one.project)}${pathSaid(one.space)} · queued by ${bySaid(one.by)} · since ${clockOf(one.since)}`,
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
 * One point of the Space runs chart: how many runs were at work and how many starts waited at `at`, in every project,
 * and each project's own at work against its at-work limit then (the tooltip's). A point is recorded each time `spaces.runs` is read (which is only on the host's news),
 * and carried forward at the CPU sampler's tick while that already runs: the chart has no clock of its own.
 */
export interface SpaceRunsPoint {
  at: number
  atWork: number
  waiting: number
  /** Each project with runs or waiting starts: its name, at work in it, and its own at-work limit. */
  projects: Array<{ name: string; atWork: number; limit: number }>
}

export function spaceRunsPoint(runs: SpacesRunsResult, at: number): SpaceRunsPoint {
  const projects = runs.projects
    ? runs.projects.map((one) => ({ name: one.name || one.id, atWork: runs.runs.filter((run) => run.project === one.id).length, limit: one.limits.atWork }))
    : runs.runs.length || runs.waiting.length
      ? [{ name: 'This project', atWork: runs.runs.length, limit: runs.limits.atWork }]
      : []
  return { at, atWork: runs.runs.length, waiting: runs.waiting.length, projects }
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
  const places = last.projects.length === 1 ? ' in 1 project' : last.projects.length > 1 ? ` across ${last.projects.length} projects` : ''
  return `Space runs: ${last.atWork} at work and ${last.waiting} waiting now${places}${last.projects.length ? ` (${limitsSaid(last)})` : ''}. Over the last ${Math.round(KEPT_MS / 60_000)} minutes, at most ${most('atWork')} at work and ${most('waiting')} waiting.`
}

/** Each project's at work against its own limit: "Alpha 2 of 3 · Beta 1 of 2". */
export function limitsSaid(point: Pick<SpaceRunsPoint, 'projects'>): string {
  return point.projects.map((one) => `${one.name} ${one.atWork} of ${one.limit}`).join(' · ')
}

/** A point's tooltip: at work and waiting in all, each project against its own limit, and the time. */
export function spaceRunsTip(point: SpaceRunsPoint): Tip {
  return { value: `${point.atWork} at work · ${point.waiting ? `${point.waiting} waiting` : 'none waiting'}`, detail: limitsSaid(point), note: clock(point.at) }
}
