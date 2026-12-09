import { cpuBusy, type Busy } from './busy.ts'

/**
 * The strain on this computer over the last few minutes, for the page's chart: how busy the CPU was
 * (what holds new runs) and the 1-minute load (said, never decided by), as the queue's own look at the
 * machine (`tick`, every few seconds) already reads them, kept in memory only. Nothing is written down
 * and nothing new is measured: a module that restarts starts an empty line.
 */

export interface Sample {
  /** ms since the epoch. */
  at: number
  load: number
  /** How busy the CPU was, in whole percent; null when it was not read yet. */
  cpu: number | null
}

/** How many samples are kept: five minutes at the queue's look every five seconds. */
export const SAMPLES_KEPT = 60

export class Strain {
  readonly #samples: Sample[] = []
  constructor(readonly kept = SAMPLES_KEPT) {}

  /** One look at the machine. A load that is not a number is not kept. */
  add(at: number, busy: Busy): void {
    if (!Number.isFinite(busy.load)) return
    this.#samples.push({ at, load: Math.round(busy.load * 100) / 100, cpu: busy.idle === null ? null : cpuBusy(busy.idle) })
    if (this.#samples.length > this.kept) this.#samples.splice(0, this.#samples.length - this.kept)
  }

  /** The samples, oldest first. */
  list(): Sample[] {
    return this.#samples.map((one) => ({ ...one }))
  }
}
