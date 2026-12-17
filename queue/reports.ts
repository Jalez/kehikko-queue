import { createHash } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'

import { LIMITS } from 'kehikot-module-protocol'

import type { Run } from './queue.ts'

/**
 * Reports: a run's result told to the session that asked for it (`messages.notify`), only when that session
 * did not read it. What's done leaves; only who needs to know is told.
 *
 * - A run's end is held for `READ_WINDOW_MS`. The asker reading its result in that time (`queue_wait`,
 *   `queue_status` with its id, `kehikot-queue wait`), or saying it read the log (`queue_status` with `seen`),
 *   takes the report back. A wait that timed out, or whose caller went away before the result, read nothing.
 *   A sub-agent that reads its own run never lands a line in its parent's conversation.
 * - ONE report at a time per session (Jalez/kehikko#1066). A report sent waits at the host while the session
 *   works. A result it names that is read meanwhile, or another run that ends, takes it back
 *   (`messages.withdraw`, protocol 2.194.0) and what is still unread goes in one new line. So a session that
 *   comes to its prompt is told once, of what it has not read, and never of a run it read long ago. Once the
 *   session was handed a report, it stands, and the next is a new one.
 * - Reading by ANOTHER session (`Queue.read`) takes nothing back: the asker has not read it.
 * - Never a backlog: several runs are one line (`reportFor`). A run that ended more than `GIVE_UP_MS` before
 *   it could be told at all (the queue restarted, the host was away) is dropped. One that was told and taken
 *   back with others is never dropped: the session has not heard of it.
 * - A report the host could not take (Kehikot away: an update, a restart) is tried again after `RETRY_MS`, then
 *   twice as long each time up to `RETRY_MOST_MS`, until the run is `GIVE_UP_MS` old, so an outage of minutes
 *   does not lose it; one the host says it cannot deliver (no such session, a host too old) is dropped. A try
 *   again carries the same key, so a report whose answer was lost is not said twice.
 * - The host delivers it as any message, so the person's setting "Messages wake an idle session" decides
 *   whether it is typed in at all.
 *
 * Kept on disk (`file`, in the queue's own folder), what waits and what was sent, so a restart of Queue neither
 * loses a report that was due nor forgets the one it may have to take back. Still a courtesy: the run's result is
 * kept in the queue either way.
 */
export const READ_WINDOW_MS = 60_000
export const GATHER_MS = 10_000
export const GIVE_UP_MS = 30 * 60_000
export const RETRY_MS = 30_000
/** The longest wait between two tries of a report the host did not take. */
export const RETRY_MOST_MS = 5 * 60_000
/** How long a report that was sent is remembered, to take it back when its result is read: the host keeps an unread message no longer. */
export const SENT_KEEP_MS = 24 * 60 * 60_000
/** The most characters the one line for several runs takes. */
export const FOLDED_MOST = 600

/** When a report the host did not take is tried again, after `tries` tries. */
export const retryAfter = (tries: number): number => Math.min(RETRY_MS * 2 ** tries, RETRY_MOST_MS)

/** `told`: the host took it. `refused`: not now. `gone`: the host does not know the token, or is too old. */
export type Told = 'told' | 'refused' | 'gone'
/** What sending one report came to, and the message it became (`null`: an older host, or not told). */
export type Sent = { told: Told; id: number | null }
/** `taken`: the session will not be handed it. `handed`: it was, or the host cannot take one back. `away`: no host answered. */
export type TakenBack = 'taken' | 'handed' | 'away'

/** `round`: how many reports that named this run were taken back, so a new one has a key of its own. */
type Pending = { run: Run; due: number; tries: number; round?: number }
/** The report a session may not have been handed yet: the message, the runs it names, and those read since. */
type Out = { id: number; at: number; runs: Array<{ run: Run; round: number }>; read: string[]; due: number | null; tries: number }

export type ReportsOptions = {
  /** Send one message to the session with this place token. The same key is never two messages. */
  send(token: string, body: string, key: string): Promise<Sent>
  /** Take back a message the session was not handed yet. Absent: none can be. */
  takeBack?(token: string, id: number): Promise<TakenBack>
  clock?: () => number
  /** How long a result may wait to be read before it is told. */
  windowMs?: number
  /** Set a timer; the default is an unref'd `setTimeout`. */
  later?: (then: () => void, ms: number) => { cancel(): void }
  /** Where the reports waiting to be told, and the ones sent, are kept, so a restart keeps them; absent: memory only (tests). */
  file?: string
}

/** The order outcomes are said in: what went wrong first. */
const ORDER = ['failed', 'lost', 'cancelled', 'passed']

const outcomeOf = (run: Pick<Run, 'state'>): string =>
  run.state === 'passed' ? 'passed' : run.state === 'failed' ? 'failed' : run.state === 'lost' ? 'lost' : 'cancelled'

/**
 * The one line for several runs: how many of each outcome, what went wrong first, each by its label and id while
 * there is room, so the session can read the one it cares for without a list.
 */
export function foldedSaid(runs: Array<Pick<Run, 'state' | 'label' | 'id'>>): string {
  const tail = ' queue_wait with an id reads one.'
  const groups = ORDER.map((outcome) => ({ outcome, runs: runs.filter((run) => outcomeOf(run) === outcome) })).filter((one) => one.runs.length)
  let room = FOLDED_MOST - `${runs.length} runs finished: `.length - tail.length - groups.length * 30
  const parts = groups.map(({ outcome, runs: of }) => {
    const names: string[] = []
    for (const run of of) {
      const label = run.label.replace(/\s+/g, ' ').trim()
      const name = `${JSON.stringify(label.length > 40 ? `${label.slice(0, 39)}…` : label)} ${run.id}`
      if (name.length + 2 > room) break
      names.push(name)
      room -= name.length + 2
    }
    const more = of.length - names.length
    const list = names.length ? ` (${names.join(', ')}${more ? `, and ${more} more` : ''})` : ''
    return `${of.length} ${outcome}${list}`
  })
  return `${runs.length} runs finished: ${parts.join('; ')}.${tail}`
}

/** The one line for what is due to one session: a single run's own (`lineFor`), or all of them in one (`foldedSaid`). */
export function reportFor(runs: Run[], lineFor: (run: Run) => string): string {
  const sorted = [...runs].sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
  return (sorted.length === 1 ? lineFor(sorted[0]!) : foldedSaid(sorted)).slice(0, LIMITS.MESSAGE_BODY)
}

/** The key of one report: the same runs told again after a lost answer have the same, and a new report of them after one was taken back another. */
const keyOf = (token: string, runs: Array<{ run: Run; round: number }>): string =>
  createHash('sha256').update([token, ...runs.map((one) => `${one.run.id}:${one.round}`).sort()].join('\n')).digest('base64url').slice(0, 32)

const isRun = (run: unknown): run is Run => !!run && typeof run === 'object' && typeof (run as Run).id === 'string' && typeof (run as Run).asker?.token === 'string'

export class Reports {
  readonly #pending = new Map<string, Pending>()
  /** The one report sent to each session, by its place token, until it is known to have been handed or is too old. */
  readonly #out = new Map<string, Out>()
  readonly #clock: () => number
  readonly #window: number
  readonly #later: NonNullable<ReportsOptions['later']>
  #timer: { at: number; cancel(): void } | null = null
  #sending = false
  /** The runs in the message being sent now, and which of them were read meanwhile. */
  readonly #inFlight = new Map<string, boolean>()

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
    /* What was waiting to be told when Queue last stopped, told as it comes due, and what was sent, as if Queue had not stopped. */
    this.#load()
    this.#schedule()
  }

  #load(): void {
    if (!this.options.file) return
    try {
      const kept = JSON.parse(readFileSync(this.options.file, 'utf8')) as { pending?: unknown; out?: unknown }
      for (const one of Array.isArray(kept.pending) ? (kept.pending as Pending[]) : []) {
        if (one && typeof one.due === 'number' && typeof one.tries === 'number' && isRun(one.run)) this.#pending.set(one.run.id, one)
      }
      for (const entry of Array.isArray(kept.out) ? (kept.out as Array<[string, Out]>) : []) {
        const [token, one] = Array.isArray(entry) ? entry : []
        if (typeof token !== 'string' || !one || typeof one.id !== 'number' || typeof one.at !== 'number' || !Array.isArray(one.runs) || !Array.isArray(one.read)) continue
        if (one.runs.every((each) => isRun(each?.run))) this.#out.set(token, one)
      }
    } catch {
      /* None kept, or not readable: nothing waits. */
    }
  }

  /** Keep what waits to be told and what was sent, beside the runs (written whole, then renamed, as `runs.json` is). */
  #keep(): void {
    const file = this.options.file
    if (!file) return
    try {
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify({ version: 1, pending: [...this.#pending.values()], out: [...this.#out] })}\n`, { mode: 0o600 })
      renameSync(temporary, file)
    } catch {
      /* A courtesy: a folder that went away (a test's scratch) is not an error. */
    }
  }

  /** A run ended. Held for its read window, unless it was asked with no place: then nobody can be told. */
  ended(run: Run): void {
    if (!run.asker.token) return
    this.#pending.set(run.id, { run, due: this.#clock() + this.#window, tries: 0 })
    this.#keep()
    this.#schedule()
  }

  /** The session that asked has read this run's result: its report is taken back, held here or sent and not yet handed over. */
  read(id: string): void {
    if (this.#inFlight.has(id)) this.#inFlight.set(id, true)
    let changed = this.#pending.delete(id)
    for (const out of this.#out.values()) {
      if (out.read.includes(id) || !out.runs.some((one) => one.run.id === id)) continue
      out.read.push(id)
      out.due = this.#clock()
      out.tries = 0
      changed = true
    }
    if (!changed) return
    this.#keep()
    this.#schedule()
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
    const dues = [...[...this.#pending.values()].map((one) => one.due), ...[...this.#out.values()].flatMap((one) => (one.due === null ? [] : [one.due]))]
    if (!dues.length) return this.#unschedule()
    const at = Math.min(...dues)
    if (this.#timer && this.#timer.at <= at) return
    this.#unschedule()
    const timer = this.#later(() => {
      if (this.#timer === handle) this.#timer = null
      void this.flush()
    }, Math.max(0, at - this.#clock()))
    const handle = { at, cancel: () => timer.cancel() }
    this.#timer = handle
  }

  /** Tell what is due now: one line per session, in place of the one it was not handed yet. Resolves when the host has answered. */
  async flush(): Promise<void> {
    if (this.#sending) return
    this.#sending = true
    try {
      const now = this.#clock()
      for (const [id, one] of this.#pending) {
        if (!one.round && one.run.finishedAt !== null && now - one.run.finishedAt > GIVE_UP_MS) this.#pending.delete(id)
      }
      for (const [token, out] of this.#out) if (now - out.at > SENT_KEEP_MS) this.#out.delete(token)
      const tokens = new Set([...[...this.#pending.values()].map((one) => one.run.asker.token!), ...this.#out.keys()])
      for (const token of tokens) await this.#tell(token)
    } finally {
      this.#sending = false
      this.#keep()
      this.#schedule()
    }
  }

  #dueFor(token: string, now: number): Pending[] {
    const all = [...this.#pending.values()].filter((one) => one.run.asker.token === token)
    return all.some((one) => one.due <= now) ? all.filter((one) => one.due <= now + GATHER_MS) : []
  }

  /** What one session is due: first the report it was not handed yet is taken back, then what it has not read goes in one. */
  async #tell(token: string): Promise<void> {
    const now = this.#clock()
    const out = this.#out.get(token)
    const readSince = out !== undefined && out.due !== null && out.due <= now
    if (!readSince && !this.#dueFor(token, now).length) return
    if (out) {
      const back = await this.#takeBack(token, out.id)
      if (back === 'away') {
        /* No host: nobody is handed anything either. Asked again later, and nothing new is sent beside it. */
        const at = this.#clock() + retryAfter(out.tries)
        out.tries += 1
        if (out.read.length) out.due = at
        for (const one of this.#dueFor(token, this.#clock())) Object.assign(one, { due: at, tries: one.tries + 1 })
        return
      }
      this.#out.delete(token)
      if (back === 'taken') {
        for (const { run, round } of out.runs) if (!out.read.includes(run.id)) this.#pending.set(run.id, { run, due: now, tries: 0, round: round + 1 })
      }
      /* Before anything is sent: a restart here finds what the taken-back report said. */
      this.#keep()
    }
    const due = this.#dueFor(token, this.#clock())
    if (!due.length) return
    const runs = due.map((one) => ({ run: one.run, round: one.round ?? 0 }))
    for (const one of due) this.#inFlight.set(one.run.id, false)
    const sent = await this.options.send(token, reportFor(due.map((one) => one.run), this.lineFor), keyOf(token, runs)).catch((): Sent => ({ told: 'refused', id: null }))
    const read = due.filter((one) => this.#inFlight.get(one.run.id) === true).map((one) => one.run.id)
    for (const one of due) this.#inFlight.delete(one.run.id)
    if (sent.told === 'refused') {
      /* Not taken: tried again later, unless it was read meanwhile. */
      for (const one of due) if (!read.includes(one.run.id)) this.#pending.set(one.run.id, { ...one, due: this.#clock() + retryAfter(one.tries), tries: one.tries + 1 })
      return
    }
    for (const one of due) this.#pending.delete(one.run.id)
    /* Read while it was being sent: taken back at once (`due`). */
    if (sent.told === 'told' && sent.id !== null) this.#out.set(token, { id: sent.id, at: this.#clock(), runs, read, due: read.length ? this.#clock() : null, tries: 0 })
  }

  async #takeBack(token: string, id: number): Promise<TakenBack> {
    if (!this.options.takeBack) return 'handed'
    return this.options.takeBack(token, id).catch((): TakenBack => 'away')
  }
}
