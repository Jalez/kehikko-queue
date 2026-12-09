import { execFile } from 'node:child_process'
import { cpus, loadavg } from 'node:os'

import { pressureOf, type Busy, type Pressure } from './busy.ts'

/**
 * Reading how busy this computer is (`busy.ts`), cheaply and without ever waiting on it.
 *
 * CPU: `os.cpus()` gives each core's times since boot; the idle share is the idle time over the total
 * between two looks. Each look keeps a snapshot; the answer is against the newest snapshot at least
 * `CPU_MIN_MS` old within the last `CPU_WINDOW_MS`, so it says the last few seconds, not since boot.
 *
 * Memory pressure: `sysctl -n kern.memorystatus_vm_pressure_level`, macOS only, run in the background at
 * most once per `PRESSURE_MS`; a look answers the last level read and never waits for the next.
 */

/** The shortest span the CPU's idle share is worked out over. */
export const CPU_MIN_MS = 2_000
/** How long a snapshot is kept. */
export const CPU_WINDOW_MS = 15_000
/** How often memory pressure is read again, at most. */
export const PRESSURE_MS = 5_000

export interface CpuTimes {
  idle: number
  total: number
}

/** All cores' idle and total time, summed. */
export function cpuTimes(list: ReturnType<typeof cpus> = cpus()): CpuTimes {
  let idle = 0
  let total = 0
  for (const one of list) {
    const t = one.times
    idle += t.idle
    total += t.user + t.nice + t.sys + t.idle + t.irq
  }
  return { idle, total }
}

/** The CPU's idle share over the last few seconds, from snapshots taken at each look. */
export class CpuIdle {
  readonly #snaps: Array<CpuTimes & { at: number }> = []
  constructor(
    private readonly read: () => CpuTimes = cpuTimes,
    private readonly clock: () => number = Date.now,
  ) {}

  /** The percent idle, whole, 0–100, or null when there is no snapshot old enough yet. */
  idle(): number | null {
    const now = this.clock()
    const times = this.read()
    while (this.#snaps.length && now - this.#snaps[0]!.at > CPU_WINDOW_MS) this.#snaps.shift()
    let base: (CpuTimes & { at: number }) | undefined
    for (const one of this.#snaps) if (now - one.at >= CPU_MIN_MS) base = one
    if (!this.#snaps.length || now - this.#snaps.at(-1)!.at >= 1_000) this.#snaps.push({ ...times, at: now })
    if (!base) return null
    const total = times.total - base.total
    if (total <= 0) return null
    return Math.round(Math.min(100, Math.max(0, ((times.idle - base.idle) / total) * 100)))
  }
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

/** How long one reading of the machine is answered again: every waiting run's sentence and the page's read in one moment say the same. */
export const BUSY_FRESH_MS = 1_000

/** This computer's busyness now, from one CPU sampler and one pressure reader, read at most once per `BUSY_FRESH_MS`. */
export function busyReader(cpu = new CpuIdle(), memory = new MemoryPressure(), load = () => loadavg()[0] ?? 0, clock: () => number = Date.now): () => Busy {
  let last: { at: number; busy: Busy } | null = null
  return () => {
    const now = clock()
    if (!last || now - last.at >= BUSY_FRESH_MS) last = { at: now, busy: { load: load(), idle: cpu.idle(), pressure: memory.level() } }
    return { ...last.busy }
  }
}
