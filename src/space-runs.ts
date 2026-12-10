import { CONTENT_SPACES, newsStamp, spacesRunsResult, spacesUnqueueResult, type SpaceRun, type SpaceRunWaits, type SpacesRunsResult, type SpaceWaiting } from 'kehikot-module-protocol'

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
