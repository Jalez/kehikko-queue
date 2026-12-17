import { execFile } from 'node:child_process'
import { cpus, loadavg } from 'node:os'

import { KEPT_MS, measure, pressureOf, SAMPLE_MS, type Busy, type CoreTimes, type Point, type Pressure } from './busy.ts'

export { KEPT_MS, SAMPLE_MS }

/**
 * Reading how busy this computer is (`busy.ts`), cheaply and without ever waiting on it: ONE sampler for
 * the process, which the queue's start decision and the page's CPU chart both read.
 *
 * CPU: `os.cpus()` gives each core's times since boot (no process is spawned); `measure` turns two looks
 * into each core's busy share and the whole computer's idle share over the time between them. A look is
 * made when somebody asks (`now`): the queue's own look at the machine (every 5 s, for its decision, while a run
 * waits or runs: an empty queue looks at nothing) and,
 * only while a page shows the chart, the page's sampler (`SAMPLE_MS`, `doors.ts`). Asked again within
 * `BUSY_FRESH_MS`, it answers the same look, so every sentence of one moment says the same. Each look is
 * one point of the chart, kept in memory for `KEPT_MS` and handed to whoever listens (the page's stream).
 *
 * Memory pressure: `sysctl -n kern.memorystatus_vm_pressure_level`, macOS only, run in the background at
 * most once per `PRESSURE_MS`; a look answers the last level read and never waits for the next.
 */

/** How long one look is answered again; also the shortest window a look measures over. */
export const BUSY_FRESH_MS = 1_000
/** A look older than this is not measured from: the average since then says nothing about now (the queue was empty, or the computer slept). */
export const STALE_MS = 15_000
/** How often memory pressure is read again, at most. */
export const PRESSURE_MS = 5_000

/** Each core's idle and total time since boot, in `os.cpus()` order. */
export function coreTimes(list: ReturnType<typeof cpus> = cpus()): CoreTimes[] {
  return list.map(({ times: t }) => ({ idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq }))
}

/** Run `sysctl` for the pressure level; resolves the level, or null when it cannot be read. */
export type PressureRead = () => Promise<Pressure | null>

export const sysctlPressure: PressureRead = () =>
  new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve(null)
    execFile('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2_000 }, (error, out) => {
      resolve(error ? null : pressureOf(Number(String(out).trim())))
    })
  })

/** The last memory pressure read, read again in the background when it is older than `PRESSURE_MS`. */
export class MemoryPressure {
  #level: Pressure | null = null
  #at = Number.NEGATIVE_INFINITY
  #reading = false
  constructor(
    private readonly read: PressureRead = sysctlPressure,
    private readonly clock: () => number = Date.now,
  ) {}

  level(): Pressure | null {
    const now = this.clock()
    if (!this.#reading && now - this.#at >= PRESSURE_MS) {
      this.#reading = true
      this.#at = now
      void this.read()
        .then((level) => void (this.#level = level))
        .catch(() => void (this.#level = null))
        .finally(() => void (this.#reading = false))
    }
    return this.#level
  }
}

/** This computer's busyness: one sampler of `os.cpus()` and one pressure reader, looked at most once per `BUSY_FRESH_MS`. */
export class Sampler {
  #times: { at: number; times: CoreTimes[] } | null = null
  #last: { at: number; busy: Busy } | null = null
  /** When the look the next one is measured from was made, while nothing is measured yet. */
  #since: number | null = null
  readonly #points: Point[] = []
  readonly #listeners = new Set<(point: Point) => void>()

  constructor(
    private readonly read: () => CoreTimes[] = coreTimes,
    private readonly memory: { level(): Pressure | null } = new MemoryPressure(),
    private readonly load: () => number = () => loadavg()[0] ?? 0,
    private readonly clock: () => number = Date.now,
  ) {}

  /** How busy the machine is now: a new look, unless the last one is under `BUSY_FRESH_MS` old. */
  now(): Busy {
    const at = this.clock()
    if (this.#last && at - this.#last.at < BUSY_FRESH_MS) return { ...this.#last.busy }
    const times = this.read()
    const before = this.stale() ? null : this.#times
    this.#since = before ? null : at
    this.#times = { at, times }
    const measured = before ? measure(before.times, times) : null
    const busy: Busy = { load: this.load(), idle: measured?.idle ?? null, pressure: this.memory.level(), ...(measured ? { cores: measured.cores } : {}) }
    this.#last = { at, busy }
    if (measured && before) {
      const point: Point = { ...busy, at, span: at - before.at, cores: measured.cores, idle: measured.idle }
      this.#points.push(point)
      while (this.#points.length && at - this.#points[0]!.at > KEPT_MS) this.#points.shift()
      for (const listener of this.#listeners) listener(point)
    }
    return { ...busy }
  }

  /** Whether there is no look to measure from: none yet, or one over `STALE_MS` old. */
  stale(): boolean {
    return !this.#times || this.clock() - this.#times.at > STALE_MS
  }

  /** How long until a look can say how busy the machine is, in ms; 0 when the last one could, or none was made. */
  settling(): number {
    return this.#since === null ? 0 : Math.max(0, this.#since + BUSY_FRESH_MS - this.clock())
  }

  /** The points of the last `KEPT_MS`, oldest first. */
  points(): Point[] {
    return this.#points.map((one) => ({ ...one }))
  }

  /** Be handed each new point. Returns the unlisten. */
  listen(then: (point: Point) => void): () => void {
    this.#listeners.add(then)
    return () => this.#listeners.delete(then)
  }
}
