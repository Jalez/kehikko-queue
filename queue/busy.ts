/**
 * How busy this computer is, as the queue decides by it. Pure, no node modules: the page imports it too.
 *
 * Not the load average. On macOS the 1-minute load counts runnable threads AND threads waiting on the
 * disk, so it sat at 14–21 on a 12-core machine whose CPU was 62% idle, and runs waited ten minutes each
 * for nothing. The queue holds new runs on two things that say whether one more run would hurt:
 *
 *  - **CPU idle**: the share of the last few seconds the cores spent idle (`os.cpus()` deltas). New runs
 *    start while it is at least `idleAbove` percent.
 *  - **Memory pressure** (macOS `kern.memorystatus_vm_pressure_level`): `critical` holds every new run;
 *    `warn` slows down — at most half of Runs at once run while it lasts.
 *
 * The load is still read and said, as a number only. The per-kind limits and Runs at once hold as ever,
 * and a run that has waited its longest starts anyway when a slot is free (`decide`).
 */

export type Pressure = 'normal' | 'warn' | 'critical'

export interface Busy {
  /** The 1-minute load average: said, never decided by. */
  load: number
  /** The percent of the last few seconds the cores were idle, 0–100; null before there are two samples. */
  idle: number | null
  /** The memory pressure; null where it cannot be read (not macOS). */
  pressure: Pressure | null
}

/** The CPU idle below which nothing new starts, when the person said nothing: 30%. */
export const IDLE_DEFAULT = 30

/** A machine with nothing known of it: nothing holds. */
export const UNKNOWN_BUSY: Busy = { load: 0, idle: null, pressure: null }

/** The kernel's level (`kern.memorystatus_vm_pressure_level`: 1, 2, 4) as a word; null for anything else. */
export function pressureOf(level: number): Pressure | null {
  return level === 1 ? 'normal' : level === 2 ? 'warn' : level === 4 ? 'critical' : null
}

/** How busy the CPU is, in whole percent: 100 less the idle. */
export const cpuBusy = (idle: number): number => Math.round(100 - idle)

/** How many may run at once while memory pressure is `warn`: half of `most`, at least one. */
export const warnMost = (most: number): number => Math.max(1, Math.floor(most / 2))

/**
 * What holds a new run now, in a few words ("CPU 85% busy", "memory pressure critical"), or null when
 * nothing does. `running` and `most` are for `warn`, which holds only once half of Runs at once run.
 */
export function heldBy(busy: Busy, idleAbove: number, running: number, most: number): string | null {
  if (busy.pressure === 'critical') return 'memory pressure critical'
  if (busy.pressure === 'warn' && running >= warnMost(most)) return `memory pressure high, ${running} running (at most ${warnMost(most)} while it is)`
  if (busy.idle !== null && busy.idle < idleAbove) return `CPU ${cpuBusy(busy.idle)}% busy`
  return null
}

/** The CPU limit as every place says it: "Pause new runs when the CPU is more than 70% busy". */
export const idleLimitSaid = (idleAbove: number): string => `Pause new runs when the CPU is more than ${Math.round(100 - idleAbove)}% busy`

/** The machine in a few words: "CPU 38% busy · load 14.2 · memory normal". */
export function busySaid(busy: Busy): string {
  const cpu = busy.idle === null ? 'CPU not read yet' : `CPU ${cpuBusy(busy.idle)}% busy`
  const memory = busy.pressure === null ? '' : ` · memory pressure ${busy.pressure}`
  return `${cpu} · load ${Math.round(busy.load * 10) / 10}${memory}`
}
