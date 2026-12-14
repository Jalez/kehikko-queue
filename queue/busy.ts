/**
 * How busy this computer is, as the queue decides by it and the page draws it. Pure, no node modules: the
 * page imports it too.
 *
 * Not the load average. On macOS the 1-minute load counts runnable threads AND threads waiting on the
 * disk, so it sat at 14–21 on a 12-core machine whose CPU was 62% idle, and runs waited ten minutes each
 * for nothing. The queue holds new runs on two things that say whether one more run would hurt:
 *
 *  - **Free cores**: how many cores' worth of the computer were idle over the last look (`measure`, from
 *    `os.cpus()` deltas), less the share the person keeps free for themselves (`idleAbove`). macOS cannot
 *    pin work to a core, so a run that needs two cores starts while at least two cores' WORTH is free,
 *    spread over however many cores (`coresFor` in `kinds.ts` says how many a run needs).
 *  - **Memory pressure** (macOS `kern.memorystatus_vm_pressure_level`): `critical` holds every new run;
 *    `warn` slows down — at most half of Runs at once run while it lasts.
 *
 * `measure` is the ONE way the CPU is measured: the queue's start decision and the page's chart both read
 * what it says, from the one sampler (`sample.ts`). The load is still read and said, as a number only.
 */

export type Pressure = 'normal' | 'warn' | 'critical'

export interface Busy {
  /** The 1-minute load average: said, never decided by. */
  load: number
  /** The percent of the whole computer (all cores) that was idle over the last look, 0–100; null before there are two looks. */
  idle: number | null
  /** The memory pressure; null where it cannot be read (not macOS). */
  pressure: Pressure | null
  /** Each core's own busy percent (0–100 of that core) over the same look; absent or empty before there are two looks. */
  cores?: number[]
}

/**
 * The share of the computer kept free for the person, in percent, when they said nothing: a run starts only
 * while its own cores are free on top of it. Before 0.20.22 it was 30% of the computer idle before a run of
 * any size; 15% kept plus a two-core run on 12 cores is about the same.
 */
export const IDLE_DEFAULT = 15

/** A machine with nothing known of it: nothing holds. */
export const UNKNOWN_BUSY: Busy = { load: 0, idle: null, pressure: null }

/** The kernel's level (`kern.memorystatus_vm_pressure_level`: 1, 2, 4) as a word; null for anything else. */
export function pressureOf(level: number): Pressure | null {
  return level === 1 ? 'normal' : level === 2 ? 'warn' : level === 4 ? 'critical' : null
}

/* ---- the one measure ---- */

/** How often the CPU is looked at while a page shows the chart: the chart's sampling window, in ms. */
export const SAMPLE_MS = 2_000
/** How long the chart's points are kept, on the server and on the page: five minutes. */
export const KEPT_MS = 5 * 60_000

/** One look at the machine: how busy it was over `span` ms up to `at`. What the page's chart draws. */
export interface Point extends Busy {
  /** ms since the epoch. */
  at: number
  /** The window the CPU was measured over, in ms: the time since the look before. */
  span: number
  cores: number[]
  idle: number
}

/** The points with `point` added, the ones older than `KEPT_MS` before it dropped. Pure: the page keeps its chart with it. */
export function kept(points: readonly Point[], point: Point): Point[] {
  return [...points.filter((one) => point.at - one.at <= KEPT_MS && one.at < point.at), point]
}

/** One core's times since boot, as `os.cpus()` gives them, summed to what the measure needs. */
export interface CoreTimes {
  idle: number
  total: number
}

export interface Measure {
  /** Each core's busy percent of that core, whole, in `os.cpus()` order. */
  cores: number[]
  /** The percent of the whole computer that was idle, to one decimal. */
  idle: number
}

const tenth = (n: number) => Math.round(n * 10) / 10
const clamp = (n: number) => Math.min(100, Math.max(0, n))

/**
 * How busy each core and the whole computer were between two looks at `os.cpus()`. Null when the two
 * looks do not compare (a core came or went, a counter went back, or no time passed). The whole is every
 * core's idle time over every core's time, so each core counts as much as any other.
 */
export function measure(before: readonly CoreTimes[], after: readonly CoreTimes[]): Measure | null {
  if (!before.length || before.length !== after.length) return null
  let idle = 0
  let total = 0
  const cores: number[] = []
  for (let i = 0; i < after.length; i++) {
    const di = after[i]!.idle - before[i]!.idle
    const dt = after[i]!.total - before[i]!.total
    if (dt < 0 || di < 0) return null
    idle += di
    total += dt
    cores.push(dt > 0 ? Math.round(clamp(100 - (di / dt) * 100)) : 0)
  }
  if (total <= 0) return null
  return { cores, idle: tenth(clamp((idle / total) * 100)) }
}

/** How busy the whole computer is, in whole percent: 100 less the idle. */
export const cpuBusy = (idle: number): number => Math.round(100 - idle)

/** How many cores' worth were busy, to one decimal: 38% of 12 cores is 4.6. */
export const coresBusy = (idle: number, count: number): number => tenth(((100 - idle) / 100) * count)

/** How many cores' worth the person keeps free (`idleAbove` percent of `count`), to one decimal. */
export const coresKept = (idleAbove: number, count: number): number => tenth((idleAbove / 100) * count)

/** How many cores' worth are free for a new run: idle, less what the person keeps free; null before the CPU was read. */
export function freeCores(busy: Pick<Busy, 'idle' | 'cores'>, idleAbove: number): number | null {
  const count = busy.cores?.length ?? 0
  if (busy.idle === null || count === 0) return null
  return Math.max(0, tenth((busy.idle / 100) * count - (idleAbove / 100) * count))
}

export const coresSaid = (n: number): string => `${n} core${n === 1 ? '' : 's'}`

/** How many may run at once while memory pressure is `warn`: half of `most`, at least one. */
export const warnMost = (most: number): number => Math.max(1, Math.floor(most / 2))

/**
 * What holds a new run that needs `need` cores now, in a few words ("1 core free, needs 2", "memory
 * pressure critical"), or null when nothing does. `running` and `most` are for `warn`, which holds only
 * once half of Runs at once run. Free cores are said whole: 1.7 free is "1 core free".
 */
export function heldBy(busy: Busy, idleAbove: number, running: number, most: number, need = 1): string | null {
  if (busy.pressure === 'critical') return 'memory pressure critical'
  if (busy.pressure === 'warn' && running >= warnMost(most)) return `memory pressure high, ${running} running (at most ${warnMost(most)} while it is)`
  const free = freeCores(busy, idleAbove)
  if (free !== null && free < need) return `${coresSaid(Math.floor(free))} free, needs ${need}`
  return null
}

/** The CPU rule as every place says it: "Keep 15% of the computer free; a run starts while its own cores are free on top of that". */
export const idleLimitSaid = (idleAbove: number): string => `Keep ${Math.round(idleAbove)}% of the computer free; a run starts while its own cores are free on top of that`

/** The machine in a few words: "4.6 of 12 cores busy (38%) · load 14.2 · memory pressure normal". */
export function busySaid(busy: Busy): string {
  const count = busy.cores?.length ?? 0
  const cpu = busy.idle === null || !count ? 'CPU not read yet' : `${coresBusy(busy.idle, count)} of ${coresSaid(count)} busy (${cpuBusy(busy.idle)}%)`
  const memory = busy.pressure === null ? '' : ` · memory pressure ${busy.pressure}`
  return `${cpu} · load ${Math.round(busy.load * 10) / 10}${memory}`
}
