import { heldBy, IDLE_DEFAULT, type Busy } from './busy.ts'
import { coresFor, KIND_WORDS, limitOf, type Kind, type Limited } from './kinds.ts'

/**
 * When a queued run starts. Pure: the queue hands in what is waiting, what is running, how busy the
 * machine is (`busy.ts`) and the clock, and this says which run starts now, or none and why.
 *
 *  - At most `most` heavy runs at once, and of each limited kind at most its own limit
 *    (`perKind`: one typecheck, one e2e, two test suites…), machine-wide. A run whose kind is full
 *    waits; the next one in line whose kind has room starts instead.
 *  - No new run while fewer cores' worth are free than it needs (`coresFor` its kind; free is idle less
 *    the `idleAbove` percent the person keeps), or memory pressure is critical; at memory pressure
 *    `warn`, no more than half of `most` (`heldBy`). The machine is busy with something, often runs
 *    that are not in this queue. The first in line decides: a small run never jumps a big one. The load average decides nothing: on macOS it
 *    counts threads waiting on the disk, and stood far above the cores while the CPU was mostly idle.
 *  - But never forever: a run that has waited `waitMs` starts when a slot is free, however busy.
 *    The oldest such run goes first.
 *  - Otherwise in order: a push (somebody waiting at a terminal) before anything else, first come first
 *    served within a priority, as the person reordered it.
 */

export interface Capacity {
  /** How many runs at once. */
  most: number
  /** The percent of the computer kept free for the person: a run starts while its own cores are free on top of it (until it has waited `waitMs`). */
  idleAbove: number
  /** How long a run waits for the machine to ease before it starts anyway, in ms. */
  waitMs: number
  /** How many of each limited kind (`limitOf`) may run at once; a kind absent, or 0, has no limit of its own. */
  perKind?: Partial<Record<Limited, number>>
  /** How long a waiting app restart waits for the runs running before it goes anyway, in ms (issue #85); absent: `RESTART_WAIT_MS`. */
  restartWaitMs?: number
}

export interface Waiting {
  bee?: string
  id: string
  /** Lower goes first: 0 is a push. */
  pri: number
  /** Within a priority, lower goes first: when it was asked for, unless the person moved it. */
  rank: number
  queuedAt: number
  /** Its kind, for the limit of its own; absent is a kind with none. */
  kind?: string
}

/** What is running, as far as the schedule needs: its kind; and, for what an app restart waits on, its name and idleness. */
export interface Running {
  bee?: string
  kind: string
  id?: string
  label?: string
  /** Since when its processes have used almost no CPU and it has written no output (`queue/idle.ts`), or null while it works. */
  quietSince?: number | null
  /** When the queue stops it as idle in its slot (`quietSince` plus the idle threshold), if it stays quiet; null while it works. */
  idleAt?: number | null
}

export const KIND_PRIORITY: Record<string, number> = { push: 0, verify: 1, build: 1, task: 1, review: 1, other: 1, typecheck: 1, e2e: 1, restart: 1 }

export const priorityOf = (kind: string): number => KIND_PRIORITY[kind] ?? 1

/** The capacity of a machine with `cores` cores, before the person says otherwise. */
export function defaultCapacity(cores: number): Capacity {
  const n = Math.max(1, Math.floor(cores))
  return { most: Math.max(1, Math.floor(n / 6)), idleAbove: IDLE_DEFAULT, waitMs: 10 * 60_000 }
}

/** The queue in the order it starts in, however busy: priority, then rank, then id. */
export function ordered<T extends Waiting>(waiting: readonly T[]): T[] {
  return [...waiting].sort((a, b) => a.pri - b.pri || a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** How many may run at once of the kind `kind` counts against, and how many of it run now; null when it has no limit of its own. */
export function kindRoom(kind: string | undefined, running: readonly Running[], capacity: Capacity): { limit: Limited; most: number; now: number } | null {
  const limit = kind ? limitOf(kind) : null
  const most = limit ? capacity.perKind?.[limit] : undefined
  if (!limit || !most || most <= 0) return null
  return { limit, most, now: running.filter((one) => limitOf(one.kind) === limit).length }
}

const full = (one: Waiting, running: readonly Running[], capacity: Capacity) => {
  const room = kindRoom(one.kind, running, capacity)
  return !!room && room.now >= room.most
}

/** `running` as a count (what callers before per-kind limits passed) or as the runs, by kind. */
const asRuns = (running: number | readonly Running[]): readonly Running[] => (typeof running === 'number' ? Array.from({ length: running }, () => ({ kind: '' })) : running)

export type Decision = { start: string; overdue: boolean } | { start: null; why: string }

/** The kind of an app restart held behind the runs ahead of it (protocol 2.110.0, `work.queue` `hold`). */
export const RESTART_KIND = 'restart'

/**
 * How long an app restart waits for the runs running before it goes anyway (issue #85): a run that never
 * ends must not hold the whole queue behind it. What is running then carries on through the restart in
 * its own process group, and is picked up again after it (`queue/runner.ts`).
 */
export const RESTART_WAIT_MS = 20 * 60_000

/** When a restart asked for at `queuedAt` goes, however many runs are still running. */
export const restartGoesAt = (queuedAt: number, capacity: Capacity): number => queuedAt + (capacity.restartWaitMs ?? RESTART_WAIT_MS)

/**
 * An app restart waiting in the queue is a barrier (protocol 2.110.0): the runs ahead of it go as
 * ever, nothing behind it starts (the restart would cut it off), and it goes itself once nothing is
 * ahead of it and nothing is running, however busy (it runs nothing). It never waits on a
 * sleeping run: the queue stops a run idle in its slot whatever waits (issue #60, `queue/queue.ts`);
 * and it waits for a working one only until `restartGoesAt` (issue #85).
 */
export function decide(waiting: readonly Waiting[], running: number | readonly Running[], busy: Busy, now: number, capacity: Capacity, settling = false): Decision {
  const runs = asRuns(running)
  if (!waiting.length) return { start: null, why: 'Nothing is waiting.' }
  const order = ordered(waiting)
  /* The app restart has gone: nothing starts for it to cut off. */
  if (runs.some((one) => one.kind === RESTART_KIND)) return { start: null, why: 'Kehikot is restarting.' }
  const barrier = order.findIndex((one) => one.kind === RESTART_KIND)
  // A queued Bee run blocked by the occupied slot must not extend the restart deadline.
  if (barrier > 0 && now >= restartGoesAt(order[barrier]!.queuedAt, capacity) &&
      runs.some((one) => one.bee) && order.slice(0, barrier).every((one) => one.bee))
    return { start: order[barrier]!.id, overdue: true }
  if (barrier === 0) {
    if (runs.length === 0) return { start: order[0]!.id, overdue: false }
    if (now >= restartGoesAt(order[0]!.queuedAt, capacity)) return { start: order[0]!.id, overdue: true }
    return { start: null, why: `The app restart waits for ${restartWaitsOn(runs, 0, now)} to finish.` }
  }
  const ready = barrier < 0 ? order : order.slice(0, barrier)
  const bee = runs.some((one) => one.bee) ? undefined : ready.find((one) => one.bee)
  // The Mac sampler only gates local work. Compare both eligible heads in manual order.
  if (settling) return bee ? { start: bee.id, overdue: false } : { start: null, why: 'Measuring local capacity.' }
  const local = decideLocal(ready.filter((one) => !one.bee), runs.filter((one) => !one.bee), busy, now, capacity)
  if (bee && ready.find((one) => one === bee || one.id === local.start) === bee)
    return { start: bee.id, overdue: false }
  return local
}

function decideLocal(waiting: readonly Waiting[], runs: readonly Running[], busy: Busy, now: number, capacity: Capacity): Decision {
  if (runs.length >= capacity.most) return { start: null, why: `${runs.length} running, and ${capacity.most} at once is the most.` }
  const queue = waiting.filter((one) => !full(one, runs, capacity))
  if (!queue.length) return { start: null, why: 'Every waiting run\'s kind is running as many at once as it may.' }
  const held = heldBy(busy, capacity.idleAbove, runs.length, capacity.most, coresFor(queue[0]!.kind))
  if (held === null) return { start: queue[0]!.id, overdue: false }
  const overdue = queue.filter((one) => now - one.queuedAt >= capacity.waitMs).sort((a, b) => a.queuedAt - b.queuedAt || a.rank - b.rank)
  if (overdue.length) return { start: overdue[0]!.id, overdue: true }
  return { start: null, why: `Held: ${held}.` }
}

/**
 * Why one waiting run has not started, in a sentence a person or an agent reads: its place, and what
 * it waits for. `position` counts from 1.
 */
export function waitingSaid(id: string, waiting: readonly Waiting[], running: number | readonly Running[], busy: Busy, now: number, capacity: Capacity): string {
  let runs = asRuns(running)
  const queue = ordered(waiting)
  const at = queue.findIndex((one) => one.id === id)
  if (at < 0) return ''
  const me = queue[at]!
  const ahead = at === 0 ? 'Next' : `${at + 1}${ordinal(at + 1)} in the queue`
  const barrier = queue.findIndex((one) => one.kind === RESTART_KIND)
  if (me.kind === RESTART_KIND) {
    const before = at + runs.length
    if (before === 0) return `${ahead}: restarts Kehikot now.`
    const when = `${ahead}: restarts Kehikot when ${restartWaitsOn(runs, at, now)} ${before === 1 ? 'finishes' : 'finish'}`
    return at === 0 ? `${when}, or in ${minutes(restartGoesAt(me.queuedAt, capacity) - now)} anyway; what is running then carries on.` : `${when}.`
  }
  /* Behind a restart that is itself waiting: said is what everything is behind, by name (issue #60), and when it goes anyway (issue #85). */
  if (barrier >= 0 && at > barrier) {
    const anyway = barrier === 0 ? `; the restart goes in ${minutes(restartGoesAt(queue[barrier]!.queuedAt, capacity) - now)} anyway` : ''
    return `${ahead}: waits behind the app restart, which would cut it off; the restart waits for ${restartWaitsOn(runs, barrier, now)}${anyway}.`
  }
  if (me.bee) return runs.some((one) => one.bee) ? 'Waiting for the Bee slot.' : 'In line for Bee.'
  runs = runs.filter((one) => !one.bee)
  if (runs.length >= capacity.most) return `${ahead}: waiting for one of the ${runs.length} running to finish (${capacity.most} at once).`
  const room = kindRoom(me.kind, runs, capacity)
  if (room && room.now >= room.most) {
    const words = KIND_WORDS[room.limit as Kind]
    return `${ahead}: waiting for the ${room.now === 1 ? `${words} run` : `${room.now} ${words} runs`} running to finish (${room.most} ${words} at once).`
  }
  const held = heldBy(busy, capacity.idleAbove, runs.length, capacity.most, coresFor(me.kind))
  if (held !== null) {
    const anyway = Math.max(0, me.queuedAt + capacity.waitMs - now)
    return `${ahead}: held: ${held}; starts when it eases, or in ${minutes(anyway)} anyway.`
  }
  return `${ahead}.`
}

/** The most running runs an app restart's line names; the rest are counted. */
const NAMED_MOST = 3

/**
 * What an app restart waits for, by name, so whoever reads it knows what to cancel (issue #60):
 * `"bun run db:migrate" (r1a2b3), quiet for 3 min (stopped in 2 minutes if it stays idle)`, and
 * the waiting runs ahead of it counted.
 */
export function restartWaitsOn(running: readonly Running[], waitingAhead: number, now: number): string {
  const named = running.slice(0, NAMED_MOST).map((one) => {
    const name = `${one.label ? JSON.stringify(one.label) : 'a run'}${one.id ? ` (${one.id})` : ''}`
    if (typeof one.quietSince !== 'number' || typeof one.idleAt !== 'number') return name
    return `${name}, quiet for ${Math.max(1, Math.round((now - one.quietSince) / 60_000))} min (stopped in ${minutes(one.idleAt - now)} if it stays idle)`
  })
  if (running.length > NAMED_MOST) named.push(`${running.length - NAMED_MOST} more running`)
  if (waitingAhead > 0) named.push(`the ${waitingAhead === 1 ? 'run' : `${waitingAhead} runs`} waiting ahead of it`)
  if (!named.length) return 'nothing'
  return named.length === 1 ? named[0]! : `${named.slice(0, -1).join('; ')} and ${named.at(-1)}`
}

function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return 'th'
  return n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'
}

export function minutes(ms: number): string {
  const m = Math.ceil(ms / 60_000)
  return m <= 1 ? 'a minute' : `${m} minutes`
}

export type Move = 'up' | 'down' | 'top'

/**
 * Where a waiting run goes when the person moves it: its new priority and rank, so that it sits just
 * before (up, top) or just after (down) its neighbour in `ordered`. Null when it cannot move that way.
 */
export function moved(waiting: readonly Waiting[], id: string, to: Move): { pri: number; rank: number } | null {
  const queue = ordered(waiting)
  const at = queue.findIndex((one) => one.id === id)
  if (at < 0) return null
  if (to === 'top' || to === 'up') {
    if (at === 0) return null
    const target = to === 'top' ? 0 : at - 1
    const after = queue[target]!
    const before = target > 0 ? queue[target - 1]! : null
    const rank = before && before.pri === after.pri ? (before.rank + after.rank) / 2 : after.rank - 1
    return { pri: after.pri, rank }
  }
  if (at === queue.length - 1) return null
  const before = queue[at + 1]!
  const after = at + 2 < queue.length ? queue[at + 2]! : null
  const rank = after && after.pri === before.pri ? (before.rank + after.rank) / 2 : before.rank + 1
  return { pri: before.pri, rank }
}
