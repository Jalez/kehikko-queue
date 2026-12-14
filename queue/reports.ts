import { readFileSync, renameSync, writeFileSync } from 'node:fs'

import { LIMITS } from 'kehikot-module-protocol'

import type { Run } from './queue.ts'

/**
 * Reports: a run's result told to the session that asked for it (`messages.notify`), only when nobody
 * read it. What's done leaves; only who needs to know is told.
 *
 * - A run somebody waits on when it ends (a `queue_wait`, a CLI following it) is never reported.
 * - Any other run is held for `READ_WINDOW_MS`. Reading its result in that time (`queue_wait`,
 *   `queue_status` with its id, `kehikot-queue wait`) takes the report back: the asker already knows.
 *   A sub-agent that reads its own run never lands a line in its parent's conversation.
 * - When a report comes due it goes at once, once. Every report for the same session due then (or within
 *   `GATHER_MS`) goes in ONE message.
 * - Never a backlog: a run that ended more than `STALE_MS` before it could be told (the queue restarted, the
 *   host was away) is not told by itself; all such runs are folded into one line of counts. Past
 *   `GIVE_UP_MS` it is dropped.
 * - A report the host could not take (Kehikot away: an update, a restart) is tried again after `RETRY_MS`, then
 *   twice as long each time up to `RETRY_MOST_MS`, until the run is `GIVE_UP_MS` old, so an outage of minutes
 *   does not lose it; one the host says it cannot deliver (no such session, a host too old) is dropped.
 * - The host delivers it as any message, so the person's setting "Messages wake an idle session" decides
 *   whether it is typed in at all.
 *
 * Kept on disk (`file`, in the queue's own folder) while it waits, so a restart of Queue does not lose a report
 * that was due: above all the one that says a run was dropped for good. Still a courtesy: the run's result is
 * kept in the queue either way.
 */
export const READ_WINDOW_MS = 60_000
export const GATHER_MS = 10_000
export const STALE_MS = 5 * 60_000
export const GIVE_UP_MS = 30 * 60_000
export const RETRY_MS = 30_000
/** The longest wait between two tries of a report the host did not take. */
export const RETRY_MOST_MS = 5 * 60_000

/** When a report the host did not take is tried again, after `tries` tries. */
export const retryAfter = (tries: number): number => Math.min(RETRY_MS * 2 ** tries, RETRY_MOST_MS)

export type Told = 'told' | 'refused' | 'gone'
type Pending = { run: Run; due: number; tries: number }

export type ReportsOptions = {
  /** Send one message to the session with this place token. `gone`: the host does not know the token. */
  send(token: string, body: string): Promise<Told>
  clock?: () => number
  /** How long a result may wait to be read before it is told. */
  windowMs?: number
  /** Set a timer; the default is an unref'd `setTimeout`. */
  later?: (then: () => void, ms: number) => { cancel(): void }
  /** Where the reports waiting to be told are kept, so a restart keeps them; absent: memory only (tests). */
  file?: string
}

const outcomeOf = (run: Pick<Run, 'state'>): string =>
  run.state === 'passed' ? 'passed' : run.state === 'failed' ? 'failed' : run.state === 'lost' ? 'lost' : 'cancelled'

/** "2 passed, 1 failed": the outcomes of runs, counted, in a fixed order. */
export function countsSaid(runs: Array<Pick<Run, 'state'>>): string {
  const order = ['failed', 'passed', 'cancelled', 'lost']
  const counts = new Map<string, number>()
  for (const run of runs) counts.set(outcomeOf(run), (counts.get(outcomeOf(run)) ?? 0) + 1)
  return order.filter((one) => counts.has(one)).map((one) => `${counts.get(one)} ${one}`).join(', ')
}

/** The one line for runs that ended while nobody could be told. */
export const awaySaid = (runs: Array<Pick<Run, 'state'>>, more = false): string =>
  `${more ? 'And ' : ''}${runs.length} ${more ? 'more ' : ''}${runs.length === 1 ? 'run' : 'runs'} finished${more ? '' : ' while you were away'}: ${countsSaid(runs)} — queue_status`

/**
 * The one message for what is due to one session: a run's own line each for the fresh ones (as many as fit
 * the message), and one line of counts for the rest.
 */
export function reportFor(fresh: Run[], stale: Run[], lineFor: (run: Run) => string): string {
  const lines: string[] = []
  const rest = [...stale]
  let room = LIMITS.MESSAGE_BODY - 200
  for (const run of [...fresh].sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))) {
    const line = lineFor(run)
    if (line.length + 1 > room) {
      rest.push(run)
      continue
    }
    lines.push(line)
    room -= line.length + 1
  }
  if (rest.length) lines.push(awaySaid(rest, lines.length > 0))
  return lines.join('\n').slice(0, LIMITS.MESSAGE_BODY)
}

export class Reports {
  readonly #pending = new Map<string, Pending>()
  readonly #clock: () => number
  readonly #window: number
  readonly #later: NonNullable<ReportsOptions['later']>
  #timer: { at: number; cancel(): void } | null = null
  #sending = false
  /** The runs in the message being sent now: one read meanwhile is not tried again. */
  readonly #inFlight = new Set<string>()

  constructor(
    readonly options: ReportsOptions,
    readonly lineFor: (run: Run) => string,
  ) {
    this.#clock = options.clock ?? Date.now
    this.#window = options.windowMs ?? READ_WINDOW_MS
    this.#later =
      options.later ??
      ((then, ms) => {
        const timer = setTimeout(then, ms)
        timer.unref?.()
        return { cancel: () => clearTimeout(timer) }
      })
    /* What was waiting to be told when Queue last stopped: told as it comes due, as if Queue had not stopped. */
    for (const one of this.#kept()) this.#pending.set(one.run.id, one)
    this.#schedule()
  }

  #kept(): Pending[] {
    if (!this.options.file) return []
    try {
      const parsed = JSON.parse(readFileSync(this.options.file, 'utf8')) as { pending?: unknown }
      if (!Array.isArray(parsed.pending)) return []
      return parsed.pending.filter(
        (one): one is Pending =>
          !!one && typeof one === 'object' && typeof (one as Pending).due === 'number' && typeof (one as Pending).tries === 'number' && typeof (one as Pending).run?.id === 'string' && typeof (one as Pending).run?.asker?.token === 'string',
      )
    } catch {
      return []
    }
  }

  /** Keep what waits to be told, beside the runs (written whole, then renamed, as `runs.json` is). */
  #keep(): void {
    const file = this.options.file
    if (!file) return
    try {
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify({ version: 1, pending: [...this.#pending.values()] })}\n`, { mode: 0o600 })
      renameSync(temporary, file)
    } catch {
      /* A courtesy: a folder that went away (a test's scratch) is not an error. */
    }
  }

  /** A run ended. Held for its read window unless somebody was waiting on it, or it was asked with no place. */
  ended(run: Run, watched: boolean): void {
    if (watched || !run.asker.token) return
    this.#pending.set(run.id, { run, due: this.#clock() + this.#window, tries: 0 })
    this.#keep()
    this.#schedule()
  }

  /** Somebody read this run's result, or waits on it: its report, if one is held, is taken back. */
  read(id: string): void {
    this.#inFlight.delete(id)
    if (!this.#pending.delete(id)) return
    this.#keep()
    if (this.#pending.size === 0) this.#unschedule()
  }

  /** The runs whose report is held, for tests and the status. */
  held(): string[] {
    return [...this.#pending.keys()]
  }

  #unschedule(): void {
    this.#timer?.cancel()
    this.#timer = null
  }

  #schedule(): void {
    if (this.#pending.size === 0) return this.#unschedule()
    const at = Math.min(...[...this.#pending.values()].map((one) => one.due))
    if (this.#timer && this.#timer.at <= at) return
    this.#unschedule()
    const timer = this.#later(() => {
      if (this.#timer === handle) this.#timer = null
      void this.flush()
    }, Math.max(0, at - this.#clock()))
    const handle = { at, cancel: () => timer.cancel() }
    this.#timer = handle
  }

  /** Tell what is due now: one message per session. Resolves when the host has answered. */
  async flush(): Promise<void> {
    if (this.#sending) return
    this.#sending = true
    try {
      const now = this.#clock()
      const byToken = new Map<string, Pending[]>()
      for (const [id, one] of this.#pending) {
        if (one.run.finishedAt !== null && now - one.run.finishedAt > GIVE_UP_MS) {
          this.#pending.delete(id)
          continue
        }
        const token = one.run.asker.token!
        byToken.set(token, [...(byToken.get(token) ?? []), one])
      }
      for (const [token, all] of byToken) {
        if (!all.some((one) => one.due <= now)) continue
        const due = all.filter((one) => one.due <= now + GATHER_MS)
        for (const one of due) {
          this.#pending.delete(one.run.id)
          this.#inFlight.add(one.run.id)
        }
        const old = (one: Pending) => one.run.finishedAt !== null && now - one.run.finishedAt > STALE_MS
        const body = reportFor(due.filter((one) => !old(one)).map((one) => one.run), due.filter(old).map((one) => one.run), this.lineFor)
        let told: Told
        try {
          told = await this.options.send(token, body)
        } catch {
          told = 'refused'
        }
        /* Not taken: tried again later, unless read meanwhile or the host does not know the session. */
        for (const one of due) {
          if (told === 'refused' && this.#inFlight.has(one.run.id)) this.#pending.set(one.run.id, { run: one.run, due: this.#clock() + retryAfter(one.tries), tries: one.tries + 1 })
          this.#inFlight.delete(one.run.id)
        }
      }
    } finally {
      this.#sending = false
      this.#keep()
      this.#schedule()
    }
  }
}
