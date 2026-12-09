/**
 * The limits as every place spells them: the setting keys, the CPU limit's sentence, and the load said
 * as a number. Pure, no node modules: the page imports it too. What decides is in `busy.ts`.
 */

export { IDLE_DEFAULT, idleLimitSaid } from './busy.ts'

/** The key of the CPU limit: the percent of CPU idle below which new runs wait (0: Queue decides, 30). */
export const IDLE_KEY = 'idle_above'
/** The key of how many run at once: what the Waiting chart is about. */
export const MOST_KEY = 'most'
/** The keys of the load limit before 0.20.19 (per core, then the load itself): read no more, dropped once. */
export const OLD_LOAD_KEYS = ['load', 'load_above'] as const

/** A load as every place shows it: one decimal at most, "9" rather than "9.0". */
export const loadText = (load: number) => String(Math.round(load * 10) / 10)
