import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { join } from 'node:path'

/**
 * The CLI's own limit while Queue is away (Jalez/kehikko#765): heavy work that `kehikot-queue run` has to run
 * outside the queue still starts a few at a time, never all at once. Without it, every session whose Queue had
 * gone (Kehikot updating) waited its 20 s and then started its suites together, and the load reached 40.
 *
 * A file-lock semaphore in the queue's own folder (`local-slots/`), shared by every CLI of this user:
 *  - A command takes a ticket (`t-<time>-<pid>-<cores>`, created exclusively), and waits in ticket order.
 *  - The first ticket in line starts when a slot is free: fewer than `most` hold one, and the cores they hold
 *    plus its own fit in `cores` — the same rule Queue starts runs by (the person's Runs at once and Keep free
 *    for you, each kind's cores: `CORES_NEEDED`), without a look at the load, which only Queue takes.
 *    It renames its ticket to a hold (`h-…`), runs, and removes it when it ends.
 *  - A ticket or a hold whose process is gone is cleared by the next look.
 *  - Waiting is waiting on the folder (`fs.watch`): a look on every change, none on a timer.
 * Only node's built-in modules (and the pure `kinds.ts`), as the rest of the CLI.
 */

export interface SlotsRule {
  /** How many may hold a slot at once: the person's Runs at once. */
  most: number
  /** How many cores' worth they may hold together: the computer's cores less the share kept free. */
  cores: number
}

/** The idle share Queue keeps free when the person set none (`IDLE_DEFAULT` in queue/busy.ts). */
const KEEP_FREE_DEFAULT = 15

/** The rule from the queue's settings (`settings.json`, as Queue reads it), on a computer of `cores` cores. */
export function slotsRule(dir: string, cores: number): SlotsRule {
  let values: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) values = parsed as Record<string, unknown>
  } catch {
    /* No settings yet: Queue's defaults. */
  }
  const n = Math.max(1, Math.floor(cores))
  const said = (key: string) => (typeof values[key] === 'number' && Number.isFinite(values[key]) ? (values[key] as number) : null)
  const most = said('most')
  const idle = said('idle_above')
  const keepFree = idle !== null && idle > 0 && idle <= 95 ? idle : KEEP_FREE_DEFAULT
  return { most: most !== null && most >= 1 ? Math.floor(most) : Math.max(1, Math.floor(n / 6)), cores: Math.max(1, Math.floor(n * (1 - keepFree / 100))) }
}

export interface Entry {
  name: string
  held: boolean
  pid: number
  cores: number
}

const ENTRY = /^([th])-(\d{15})-(\d{1,9})-(\d{1,3})$/

function entryOf(name: string): Entry | null {
  const match = ENTRY.exec(name)
  return match ? { name, held: match[1] === 'h', pid: Number(match[3]), cores: Number(match[4]) } : null
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** One look: clear what is gone, and say whether `mine` (a ticket) may take a slot now. Pure but for the folder. */
export function mayStart(entries: readonly Entry[], mine: string, need: number, rule: SlotsRule): boolean {
  const holds = entries.filter((one) => one.held)
  const first = entries.filter((one) => !one.held).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))[0]
  if (first?.name !== mine) return false
  const used = holds.reduce((sum, one) => sum + one.cores, 0)
  /* A run that needs more than the whole budget still runs, alone. */
  return holds.length < rule.most && (used + need <= rule.cores || holds.length === 0)
}

/** What a slot taken says while it waits, and how it is let go. */
export interface Slot {
  release(): void
}

/**
 * Take a slot in `folder` for a run needing `need` cores: answers once it is this command's turn and there is
 * room. `say` is told once when it has to wait. `alive` and `now` are for the tests.
 */
export function takeSlot(
  folder: string,
  need: number,
  rule: SlotsRule,
  options: { say?: (line: string) => void; pid?: number; alive?: (pid: number) => boolean; now?: () => number } = {},
): Promise<Slot> {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const pid = options.pid ?? process.pid
  const isAlive = options.alive ?? alive
  const cores = Math.max(1, Math.min(999, Math.floor(need)))
  const ticket = `t-${String(options.now?.() ?? Date.now()).padStart(15, '0')}-${pid}-${cores}`
  writeFileSync(join(folder, ticket), '', { flag: 'wx', mode: 0o600 })
  const hold = `h${ticket.slice(1)}`
  let held = false
  let watcher: FSWatcher | null = null
  let told = false
  const gone = (name: string) => {
    try {
      unlinkSync(join(folder, name))
    } catch {
      /* Already gone. */
    }
  }
  const release = () => {
    watcher?.close()
    watcher = null
    gone(held ? hold : ticket)
    process.off('exit', release)
  }
  /* A command that ends while it waits or runs gives its place back. */
  process.on('exit', release)

  return new Promise<Slot>((done) => {
    const look = () => {
      if (held) return
      const entries: Entry[] = []
      for (const name of safeList(folder)) {
        const one = entryOf(name)
        if (!one) continue
        if (one.name !== ticket && !isAlive(one.pid)) gone(one.name)
        else entries.push(one)
      }
      if (!mayStart(entries, ticket, cores, rule)) {
        if (!told) {
          told = true
          const holding = entries.filter((one) => one.held).length
          options.say?.(`${holding} heavy ${holding === 1 ? 'run runs' : 'runs run'} outside the queue already (at most ${rule.most} at once, ${rule.cores} cores' worth, while Queue is away): waiting for a free slot, in order.`)
        }
        return
      }
      try {
        renameSync(join(folder, ticket), join(folder, hold))
      } catch {
        return
      }
      held = true
      watcher?.close()
      watcher = null
      done({ release })
    }
    watcher = watch(folder, () => look())
    look()
  })
}

function safeList(folder: string): string[] {
  try {
    return readdirSync(folder)
  } catch {
    return []
  }
}
