import { KIND_WORDS, type Kind } from './kinds.ts'

/**
 * A run that holds its slot for too long, and an app restart held for nothing (issue #85). Pure, and
 * free of node's own modules: the page imports `overSaid`.
 *
 * - Every kind has a time limit (`TIME_LIMITS_MS`), far past what an honest run of it takes. A run
 *   past its kind's limit is flagged (`over` on its view: the page, queue_status, the Inbox) and,
 *   `OVER_GRACE_MS` later, stopped with its process group, said on the run, its session told. A run
 *   that works but never ends (a watcher, a hung test with a busy loop) is not idle, so `idle.ts`
 *   cannot free its slot; this does.
 * - A held app restart this module finds when Kehikot started it after an app restart is dropped
 *   (`staleHoldSaid`): the restart has happened, and the host that held it, and its token, are gone.
 */

const MIN = 60_000

/** How long a run of each kind may run before it is flagged; an app restart runs nothing here. */
export const TIME_LIMITS_MS: Record<Kind, number> = {
  verify: 60 * MIN,
  typecheck: 30 * MIN,
  e2e: 90 * MIN,
  build: 60 * MIN,
  push: 60 * MIN,
  review: 60 * MIN,
  task: 180 * MIN,
  other: 180 * MIN,
  restart: 0,
}

/** How long a flagged run goes on before the queue stops it: time to see the flag and say otherwise. */
export const OVER_GRACE_MS = 5 * MIN

/** A run past its time limit: since when, when the queue stops it, and the limit. */
export interface Over {
  since: number
  stopAt: number
  limitMs: number
}

/** The time limit of a kind, the caller's own first; 0 is none. */
export const limitFor = (kind: string, limits?: Partial<Record<Kind, number>>): number => limits?.[kind as Kind] ?? TIME_LIMITS_MS[kind as Kind] ?? TIME_LIMITS_MS.other

/** Whether a running run started at `startedAt` is past its limit at `now`, and what follows; null when not. */
export function overOf(kind: string, startedAt: number | null, now: number, limits?: Partial<Record<Kind, number>>, graceMs = OVER_GRACE_MS): Over | null {
  const limitMs = limitFor(kind, limits)
  if (!limitMs || startedAt === null) return null
  const since = startedAt + limitMs
  return now >= since ? { since, stopAt: since + graceMs, limitMs } : null
}

const words = (kind: string) => KIND_WORDS[kind as Kind] ?? 'a task'
const mins = (ms: number) => Math.max(1, Math.round(ms / MIN))

/** What a person reads of a run past its time limit, and when the queue stops it. */
export function overSaid(kind: string, over: Over, now: number): string {
  const ran = mins(now - over.since + over.limitMs)
  const left = Math.max(1, Math.ceil((over.stopAt - now) / MIN))
  return `Over its time limit: it has run ${ran} min, and ${words(kind)} may run ${mins(over.limitMs)} min. The queue stops it in ${left} min and gives its slot to the runs waiting.`
}

/** Why a run past its time limit was stopped. */
export const overStopSaid = (kind: string, limitMs: number, ranMs: number): string =>
  `Stopped: it ran ${mins(ranMs)} min, past the ${mins(limitMs)} min ${words(kind)} may run. Ask for it again if it still needs to run.`

/** Why this module was started, as the host said (`restartOf` in the protocol). */
export interface Restarted {
  reason: string | null
  version: string | null
}

const VERSION_IN_LABEL = /\bto (\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/

/** `a` before `b` (< 0), the same (0) or after (> 0), by major.minor.patch. */
function compare(a: string, b: string): number {
  const parts = (v: string) => v.split(/[-+]/)[0]!.split('.').map(Number)
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

/**
 * Why a held app restart found when this module started is dropped, or null to keep it. Only when the
 * host said this start follows an app restart (`app-update`, `app-restart`): the restart it was held
 * for has happened, and the token is a gone host's. Any other start (this module alone, a crash) keeps it.
 */
export function staleHoldSaid(label: string, restarted: Restarted | null | undefined): string | null {
  if (!restarted || (restarted.reason !== 'app-update' && restarted.reason !== 'app-restart')) return null
  const target = VERSION_IN_LABEL.exec(label)?.[1] ?? null
  const running = restarted.version
  if (target && running && compare(target, running) <= 0) return `Dropped: Kehikot is already on ${running}, the version this restart was for.`
  if (target) return `Dropped: Kehikot restarted after this was asked for; to update to ${target}, ask Kehikot again.`
  return 'Dropped: Kehikot restarted after this was asked for, so this restart is done.'
}
