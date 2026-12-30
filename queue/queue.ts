import { beeCommand, beeEnv } from './bee.ts'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { LIMITS, type RunResult } from 'kehikot-module-protocol'

import { alive, running, capLog, exitFile, exitOf, LOG_MOST, logFile, readLog, shellSpawner, stopGroup, tailOf, type Spawner } from './runner.ts'
import type { Busy } from './busy.ts'
import { decide, moved, ordered, priorityOf, waitingSaid, type Capacity, type Move, type Running } from './schedule.ts'
import { ensureDirs, exitDir, logsDir } from './machine.ts'
import type { Origin } from './origin.ts'
import type { Expect } from './expect.ts'
import { FAST_MS, signatureOf } from './preflight.ts'
import { IDLE_MS, idleSince, look, QUIET_SHOWN_MS, SAMPLE_EVERY_MS, type Sampler, type Watch } from './idle.ts'
import { psSampler } from './idle-ps.ts'
import { OVER_GRACE_MS, overOf, overStopSaid, staleHoldSaid, type Over, type Restarted } from './overtime.ts'
import { missingToolSaid, withTools } from '../bin/tool-env.ts'

/**
 * The queue: every run asked for on this computer, from any session, in one list. It starts each
 * when `decide` says there is room, holds its process while it runs, and keeps what came of it.
 *
 * What is kept on disk (`runs.json` in the machine directory) is everything but the environment and
 * the caller's key — the environment lives only in memory, so a run still WAITING when this module
 * stops keeps its place with an environment made again (`restoreEnv`), and is ended as cancelled ("the
 * queue restarted") only when none can be made. A run already RUNNING carries on in its own process
 * group, and is picked up again by its pid and its exit file.
 */

export { whoAsked } from './who.ts'
export { DEFAULT_KIND, isTests, KIND_WORDS, kindSaid, RUN_KINDS, type Kind } from './kinds.ts'
import { publishedKind, type Kind } from './kinds.ts'
import { cancellerSaid, reasonOf, sessionIdOf, type Canceller } from './who.ts'
/** `lost`: a running run whose process ended without reporting (no exit code, nothing left to wait for). */
export type State = 'queued' | 'running' | 'passed' | 'failed' | 'cancelled' | 'lost'

export const LABEL_MOST = LIMITS.RUN_LABEL
export const ARGV_MOST = 256
export const ARGV_BYTES_MOST = 64 * 1024
/** Finished runs kept, newest first; older ones go with their logs. */
export const KEPT_FINISHED = 300
/** Logs and finished runs older than this go. */
export const LOG_DAYS = 7

/** Who asked, as a person reads it, and what the asker can be recognised by later. */
export interface Asker {
  /** "pre-push hook", "agent session", "a shell". */
  via: 'cli' | 'mcp'
  /** A sentence: which session, in which place. */
  said: string
  /** The place token the asker carried, or null: an MCP call with the same token owns the run. */
  token: string | null
  /** The conversation the place names, when it names one. */
  conversation: string | null
  /** The agent session that asked, as its agent CLI names it (passed by a hook, `--session`, or read from its environment). */
  session?: string | null
  /**
   * The asking session's address as Kehikot's `send_message` takes it, `{ module, session }` with the whole id
   * (issue #59), as the HOST worked it out for the place token it carried (`DoorPlace.address`). Null or absent:
   * no place token, or an older host.
   */
  address?: { module: string; session: string } | null
  /** Which agent asked, in its own words: a subagent's name, "claude-code". */
  agent?: string | null
  /**
   * The process that asked and waits (the CLI's own pid): a run still WAITING when it has gone is
   * cancelled, since nobody will read its result. Null: not known, or an agent's MCP call.
   */
  holder?: number | null
}


export interface Ask {
  bee?: string
  argv: string[]
  cwd: string
  env: Record<string, string>
  kind: Kind
  label: string
  refs: string[]
  epic: string | null
  project: string | null
  asker: Asker
  /** Where it came from, as far as was known; absent is unknown. */
  origin?: Origin | null
  /** 'fail' when the asker means it to fail (a red test first); absent is meant to pass. */
  expect?: Expect | null
  /** An app restart held for the host (kind `restart`, protocol 2.110.0): the host's token for it. */
  hold?: string | null
}

/**
 * Who asks to cancel a run: the person, or a caller. A caller owns the run with its key or the place
 * token that asked, or as one of the same agent session as the shell that asked (`conversation`,
 * `shell`). Any caller may cancel any run (issue #60): one that is not its own with a `reason`, kept
 * on the run with where the caller was (`place`) and told to the session that asked.
 */
export type By =
  | { person: true }
  | {
      key?: string | null
      token?: string | null
      /** The conversation the HOST says the caller's place token belongs to: never a name the caller sent. */
      conversation?: string | null
      /** The session a shell (the CLI, behind its token) says it is: a name, so only the CLI's door passes it. */
      shell?: string | null
      /** Why, in the caller's words: needed for a run that is not its own. */
      reason?: string | null
      /** Where the caller is, in words (`placeSaid`), as the host named it; null when it has no place. */
      place?: string | null
    }

export interface Run {
  id: string
  /** The caller's secret for cancelling its own run. Never published, never shown. */
  key: string
  label: string
  kind: Kind
  refs: string[]
  epic: string | null
  project: string | null
  bee?: string
  argv: string[]
  cwd: string
  asker: Asker
  /** Where it came from, for the jump-into button. Null: unknown (a run kept before this was recorded has none). */
  origin: Origin | null
  state: State
  /** Why it ended the way it did, when that is not plain from the exit code. */
  why: string | null
  pri: number
  rank: number
  queuedAt: number
  startedAt: number | null
  finishedAt: number | null
  exit: number | null
  pid: number | null
  /** The pid leads its own process group, so the run lives while the group does (a run kept before this has none: its pid alone is looked at). */
  group?: boolean
  /** Whether it started past the busy guard (CPU, memory), having waited its longest. */
  overdue: boolean
  /** 'fail': the asker meant it to fail. Its result is said with "as expected" or "expected to fail". */
  expect?: Expect | null
  /** An app restart held for the host (protocol 2.110.0): the host's token, handed back when it goes. Never published, never shown. */
  hold?: string | null
  /** Who cancelled it when it was not theirs, and why (issue #60). Absent: nobody else did. */
  cancelledBy?: Canceller | null
}

/** What 0.5.0 and 0.6.0 kept on a run for asking the person, which nothing reads any more: dropped as runs are read. */
const RETIRED = ['seenAt', 'seenBy', 'supersededBy', 'askerToldAt'] as const

/** A run as anyone may see it: no key, no environment. */
export type RunView = Omit<Run, 'key' | 'hold'> & {
  position: number | null
  waiting: string | null
  /** Since when a running run has used almost no CPU and written no output (issue #48), once it has for `QUIET_SHOWN_MS`, or null. Past `IDLE_MS` the queue stops it (issue #60). */
  idleSince: number | null
  /** A running run past its kind's time limit (issue #85): since when, and when the queue stops it. Null otherwise. */
  over?: Over | null
}

export interface QueueOptions {
  dir: string
  capacity(): Capacity
  /** How busy the machine is now (`busy.ts`): what holds new runs. */
  busy(): Busy
  clock?: () => number
  spawner?: Spawner
  /** Told each project whose runs changed, with its runs as the protocol's run results. */
  publish?(project: string, runs: RunResult[]): void
  /** Told whenever anything changed. */
  changed?(): void
  /** Told after every look at the machine and the runs (`tick`), changed or not: for what moves with how busy it is. */
  ticked?(): void
  /** How the processes of the running runs are looked at, for idle slots. Default: `ps`. Tests pass their own, or none (`null`). */
  sampler?: Sampler | null
  /** How long a run may use almost no CPU and write no output before it is stopped, in ms. */
  idleMs?: number
  /** Each kind's time limit, in ms, over `TIME_LIMITS_MS` (issue #85). */
  timeLimits?: Partial<Record<Kind, number>>
  /** How long a run past its time limit goes on before it is stopped, in ms. Default `OVER_GRACE_MS`. */
  overGraceMs?: number
  /**
   * Why this module was started, as the host said (`restartOf`): after an app restart, a held restart
   * found on disk has happened, and is dropped (issue #85). Absent: nothing is dropped.
   */
  restarted?: Restarted | null
  /** How often the queue looks at the machine and its runs while one waits or runs, in ms. 0: only when asked (tests). */
  tickMs?: number
  /** How long until `busy` can say how busy the machine is, in ms (the first look after a quiet while): only local work waits for this sample. */
  settling?(): number
  /**
   * Tell the host a restart it asked to have held may go (`go: true`), or was cancelled (protocol 2.110.0,
   * `restart.release`). Answers null when the host took it, or why not.
   */
  release?(token: string, go: boolean): Promise<string | null>
  /**
   * The environment a waiting run gets back after this module restarted (the module gives every run its
   * own, `restoreEnvOf` in `doors.ts`); null when none can be made, and the run is then cancelled and
   * asked for again by a CLI that waits on it.
   */
  restoreEnv?(run: Run): Record<string, string> | null
  /**
   * A line for a run's log before it starts, about the environment it was given (Jalez/kehikko#793): that the person's
   * login-shell environment could not be read, so it runs with this module's own. Null: nothing to say.
   */
  envNote?(run: Run): string | null
  /**
   * Told once when a run ends, however it ended. Not told for a run its own asker cancelled. Whether anybody waits
   * on it then says nothing: a wait can end before its answer arrives, so only a result that was handed over
   * counts (`read`).
   */
  ended?(run: Run): void
  /** Told when the session that asked for a run was handed its result (`read`): a report of it is not needed. */
  read?(id: string): void
}

const newId = () => `r${Date.now().toString(36)}${randomBytes(3).toString('hex')}`
const newKey = () => randomBytes(18).toString('base64url')
/** When a run's shell wrote its exit code: when it ended, for a run nobody was watching. */
function endedAt(file: string): number | null {
  try {
    return Math.round(statSync(file).mtimeMs)
  } catch {
    return null
  }
}

/** Whether `by` may act on the run as its own. */
function owns(run: Run, by: By): boolean {
  if ('person' in by) return true
  if ((by.key && by.key === run.key) || (by.token && run.asker.token && by.token === run.asker.token)) return true
  /* A run a shell asked for belongs to the session `status` names for it; a person's run, or a hook's, names none. */
  const session = run.asker.via === 'cli' ? sessionIdOf(run.asker) : null
  if (!session) return false
  return by.conversation === session || by.shell === session
}

/** Who reads a result: as `By`, or a shell that names no session and no place (`unnamed`). */
export type Reader = { key?: string | null; token?: string | null; conversation?: string | null; shell?: string | null; unnamed?: boolean }

/**
 * Whether a reader of a run's result is the session that asked for it (Jalez/kehikko#1066): only then is its report
 * taken back. Another session that looks at the run has not told the asker anything. A shell that names nobody counts
 * as the asker: the line that waits for a run is handed to the asker alone, and an older CLI says no name.
 */
export function readByAsker(run: Run, by: Reader): boolean {
  if (by.unnamed || owns(run, by)) return true
  const asker = [run.asker.conversation, run.asker.session, run.asker.address?.session].filter((one): one is string => Boolean(one))
  return [by.conversation, by.shell].some((one) => Boolean(one) && asker.includes(one!))
}

/** Why a caller may not cancel a run without a reason, and the ways out (issues #55, #60). */
export const NOT_YOURS = 'That run is not yours to cancel without a reason: another session, a hook or the person asked for it. '
  + 'To cancel it anyway, say why (queue_cancel with reason, or kehikot-queue cancel --reason TEXT ID): the run keeps who cancelled it and why, and the session that asked is told. '
  + 'If a shell command is still waiting on it, stopping that command cancels the run. A run from a shell belongs to the conversation when it was asked with --session '
  + '(kehikot-queue run --session ID, or KEHIKOT_SESSION_ID in the shell), and then that session can cancel it without one.'

export const ended = (state: State) => state === 'passed' || state === 'failed' || state === 'cancelled' || state === 'lost'

/** Whether a started run's process is still there: its whole group when it leads one, else its pid. */
const stillRuns = (run: Run): boolean => (run.pid === null ? false : run.group ? running(run.pid) : alive(run.pid))

/** Why a run idle in its slot was stopped (issue #60), in the person's words. */
export const idleStopSaid = (since: number, now: number): string =>
  `Stopped: idle in its slot for ${Math.max(1, Math.round((now - since) / 60_000))} min. Its processes used almost no CPU and wrote no output, so it gave its slot to the runs waiting. Ask for it again if it still needs to run.`

/** Why a run is lost, in the person's words. */
const beeUnknown = 'Bee outcome unknown. Bee may still be running. Check the worker before submitting again.'
export const LOST_WHY = 'Its process ended without reporting, so the queue let go of its slot.'

export class Queue {
  readonly #runs = new Map<string, Run>()
  readonly #env = new Map<string, Record<string, string>>()
  /** The PATH each running run was started with: what a failure that was the environment names (`missingToolSaid`). */
  readonly #paths = new Map<string, string>()
  readonly #waiters = new Set<() => void>()
  readonly #clock: () => number
  readonly #spawner: Spawner
  #timer: ReturnType<typeof setInterval> | null = null
  /** The one look made as soon as the machine has been read (`settling`). */
  #soon: ReturnType<typeof setTimeout> | null = null
  #stopped = false
  /** What each running run's tree used at the last look, for idle slots. Memory only. */
  readonly #watches = new Map<string, Watch>()
  /** Since when each running run was quiet at the last look, so a change of it (what its waiting line says) is news. */
  readonly #quiet = new Map<string, number | null>()
  /** The running runs flagged as past their time limit, so the flag is news once. */
  readonly #over = new Set<string>()
  #sampled = 0
  /** The rank the last run asked for was given (`enqueue`). */
  #lastRank = 0
  #sampling = false
  readonly #sampler: Sampler | null

  constructor(readonly options: QueueOptions) {
    this.#clock = options.clock ?? Date.now
    this.#sampler = options.sampler === undefined ? psSampler : options.sampler
    this.#spawner = options.spawner ?? shellSpawner
    ensureDirs(options.dir)
    this.#load()
    this.#follow()
  }

  stop(): void {
    this.#stopped = true
    if (this.#soon) clearTimeout(this.#soon)
    this.#soon = null
    this.#follow()
  }

  /** Whether the queue is looking at its runs on a clock now. */
  get ticking(): boolean {
    return this.#timer !== null
  }

  /** The clock runs while a run waits or runs, and never with none: there is then nothing to start and nothing to end. */
  #follow(): void {
    const wanted = !!this.options.tickMs && !this.#stopped && this.#waiting().length + this.#running().length > 0
    if (wanted && !this.#timer) {
      this.#timer = setInterval(() => this.tick(), this.options.tickMs)
      this.#timer.unref?.()
    } else if (!wanted && this.#timer) {
      clearInterval(this.#timer)
      this.#timer = null
    }
  }

  /** Look again once the machine has been read. False when it has been: decide now. */
  #settles(): boolean {
    const wait = this.#stopped ? 0 : (this.options.settling?.() ?? 0)
    if (wait <= 0) return false
    this.#soon ??= setTimeout(() => {
      this.#soon = null
      this.tick()
    }, wait)
    return true
  }

  /* ---- what is kept ---- */

  get #file() {
    return join(this.options.dir, 'runs.json')
  }

  #load(): void {
    let kept: Run[] = []
    try {
      const parsed = JSON.parse(readFileSync(this.#file, 'utf8')) as { runs?: unknown }
      if (Array.isArray(parsed.runs)) kept = parsed.runs.filter((one): one is Run => !!one && typeof (one as Run).id === 'string' && typeof (one as Run).state === 'string')
    } catch {
      /* Nothing kept yet, or unreadable: an empty queue. */
    }
    const now = this.#clock()
    for (const run of kept) {
      /* A held app restart needs no environment; an agent's run gets this module's own again. */
      const env = run.state === 'queued' && run.kind !== 'restart' && !run.bee ? (this.options.restoreEnv?.(run) ?? null) : null
      const stale = run.state === 'queued' && run.kind === 'restart' ? staleHoldSaid(run.label, this.options.restarted) : null
      if (stale) {
        /* Kehikot restarted since it was held (issue #85): done, and its host and token are gone, so nobody is told. */
        Object.assign(run, { state: 'cancelled', finishedAt: now, why: stale })
      } else if (run.state === 'queued' && run.kind === 'restart') {
        /* Still held: it goes when its turn comes, as before. */
      } else if (run.state === 'queued' && env) {
        this.#env.set(run.id, env)
      } else if (run.state === 'queued') {
        Object.assign(run, { state: 'cancelled', finishedAt: now, why: run.bee ? 'Queue restarted. Verify Bee status before resubmitting.' : 'The queue restarted before this run started. Ask for it again.' })
        this.#told(run)
      } else if (run.state === 'running') {
        const code = exitOf(exitFile(exitDir(this.options.dir), run.id))
        if (code !== null) this.#end(run, code, null, false, endedAt(exitFile(exitDir(this.options.dir), run.id)))
        else if (run.pid === null || !stillRuns(run)) {
          Object.assign(run, { state: 'lost', finishedAt: now, why: run.bee ? beeUnknown : 'Its process ended without reporting while the queue was away.' })
          this.#told(run)
        }
        /* Else: still running in its own group; `tick` looks for its exit file. */
      }
      for (const key of RETIRED) delete (run as unknown as Record<string, unknown>)[key]
      this.#runs.set(run.id, run)
    }
    this.#prune()
    this.#save()
  }

  #save(): void {
    /* A run's process can exit after the queue was stopped and its folder removed (a test's
       scratch): there is then nothing to keep, and that is not an error. */
    try {
      const runs = [...this.#runs.values()]
      const temporary = `${this.#file}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify({ version: 1, runs }, null, 1)}\n`, { mode: 0o600 })
      renameSync(temporary, this.#file)
    } catch {
      /* The folder is gone: the queue is not keeping state any more. */
    }
  }

  #prune(): void {
    const now = this.#clock()
    const finished = [...this.#runs.values()].filter((run) => ended(run.state)).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
    finished.forEach((run, at) => {
      if (at >= KEPT_FINISHED || now - (run.finishedAt ?? now) > LOG_DAYS * 86_400_000) this.#forget(run.id)
    })
    /* A log nothing names any more. */
    for (const folder of [logsDir(this.options.dir), exitDir(this.options.dir)]) {
      let names: string[] = []
      try {
        names = readdirSync(folder)
      } catch {
        continue
      }
      for (const name of names) {
        const id = name.replace(/\.log$/, '')
        if (this.#runs.has(id)) continue
        try {
          if (now - statSync(join(folder, name)).mtimeMs > 60_000) rmSync(join(folder, name), { force: true })
        } catch {
          /* Gone already. */
        }
      }
    }
  }

  #forget(id: string): void {
    this.#runs.delete(id)
    this.#env.delete(id)
    rmSync(logFile(logsDir(this.options.dir), id), { force: true })
    rmSync(exitFile(exitDir(this.options.dir), id), { force: true })
  }

  /* ---- asking ---- */

  enqueue(ask: Ask): Run {
    const now = this.#clock()
    const run: Run = {
      id: newId(),
      key: newKey(),
      label: ask.label,
      kind: ask.kind,
      refs: ask.refs,
      epic: ask.epic,
      project: ask.project,
      argv: ask.argv,
      ...(ask.bee ? { bee: ask.bee } : {}),
      cwd: ask.cwd,
      asker: ask.asker,
      origin: ask.origin ?? null,
      state: 'queued',
      why: null,
      pri: priorityOf(ask.kind),
      /* Strictly in the order asked: two asked in the same millisecond never tie on the id's random part
         (a run asked for after an app restart would otherwise sometimes go before it). */
      rank: (this.#lastRank = Math.max(now, this.#lastRank + 0.001)),
      queuedAt: now,
      startedAt: null,
      finishedAt: null,
      exit: null,
      pid: null,
      overdue: false,
      expect: ask.expect ?? null,
      ...(ask.hold ? { hold: ask.hold } : {}),
    }
    this.#runs.set(run.id, run)
    this.#env.set(run.id, ask.env)
    this.#changed(run)
    this.tick()
    return run
  }

  /**
   * Hold an app restart behind the runs ahead of it (protocol 2.110.0): one at a time — a second hold
   * takes over the one waiting, with its token and label. Not held when nothing runs or waits: the
   * host restarts now. Answers how many runs are ahead of it.
   */
  hold(token: string, label: string, asker: Asker): { held: boolean; ahead: number } {
    const waiting = this.#waiting()
    const held = waiting.find((one) => one.kind === 'restart')
    if (held) {
      Object.assign(held, { hold: token, label })
      this.#changed(held)
      return { held: true, ahead: ordered(waiting).findIndex((one) => one.id === held.id) + this.#running().length }
    }
    const others = waiting.length + this.#running().length
    if (others === 0) return { held: false, ahead: 0 }
    this.enqueue({ argv: [], cwd: this.options.dir, env: {}, kind: 'restart', label, refs: [], epic: null, project: null, asker, hold: token })
    return { held: true, ahead: others }
  }

  /**
   * Cancel a run. `by` is who asks: the person, the run's own asker, or any other caller with a
   * reason (issue #60) — one rule for every caller, no list of who may. Null when it was cancelled;
   * a sentence when it was not.
   */
  cancel(id: string, by: By): string | null {
    const run = this.#runs.get(id)
    if (!run) return 'There is no such run.'
    const mine = owns(run, by)
    const reason = 'person' in by ? null : reasonOf(by.reason)
    if (!mine && !reason) return NOT_YOURS
    if (ended(run.state)) return `That run has already ${run.state === 'passed' ? 'passed' : run.state === 'failed' ? 'failed' : run.state === 'lost' ? 'been lost' : 'been cancelled'}.`
    const cancelledBy: Canceller | null = 'person' in by || mine ? null : { session: by.conversation || by.shell || null, place: by.place ?? null, reason: reason! }
    const why = 'person' in by
      ? 'Cancelled by the person.'
      : cancelledBy
        ? `Cancelled by ${cancellerSaid(cancelledBy)}: ${cancelledBy.reason}`
        : `Cancelled by the session that asked for it.${reason ? ` ${reason}` : ''}`
    this.#stop(run, why, cancelledBy)
    /* The asker that cancelled its own run knows; anyone else's cancel is news to it. */
    if (!mine || 'person' in by) this.#told(run)
    this.tick()
    return null
  }

  /** End a run that has not ended as cancelled: its process group stopped, a held restart's host told it may not go. */
  #stop(run: Run, why: string, cancelledBy: Canceller | null = null): void {
    if (run.state === 'running' && run.pid !== null) stopGroup(run.pid)
    /* A held app restart cancelled here: the host is told, and does not restart. */
    if (run.kind === 'restart' && run.hold) void this.options.release?.(run.hold, false).catch(() => null)
    if (run.bee && run.state === 'running') why += ' ' + beeUnknown
    Object.assign(run, { state: 'cancelled', finishedAt: this.#clock(), why, ...(cancelledBy ? { cancelledBy } : {}) })
    this.#env.delete(run.id)
    this.#changed(run)
  }

  /** The person moves a waiting run. Null when moved; a sentence when not. */
  move(id: string, to: Move): string | null {
    const run = this.#runs.get(id)
    if (!run || run.state !== 'queued') return 'Only a waiting run can be moved.'
    const next = moved(this.#waiting(), id, to)
    if (!next) return to === 'down' ? 'It is already last.' : 'It is already first.'
    run.pri = next.pri
    run.rank = next.rank
    this.#changed(run)
    return null
  }

  /* ---- looking ---- */

  get(id: string): Run | undefined {
    return this.#runs.get(id)
  }

  #waiting(): Run[] {
    return [...this.#runs.values()].filter((run) => run.state === 'queued')
  }

  #running(): Run[] {
    return [...this.#runs.values()].filter((run) => run.state === 'running')
  }

  /** The running runs as the schedule reads them: with since when each has been quiet, and when that makes it idle in its slot. */
  #runningSeen(): (Run & Running)[] {
    return this.#running().map((run) => {
      const quietSince = this.#watches.get(run.id)?.quietSince ?? null
      return { ...run, quietSince, idleAt: quietSince === null ? null : quietSince + (this.options.idleMs ?? IDLE_MS) }
    })
  }

  view(run: Run): RunView {
    const { key: _key, hold: _hold, ...rest } = run
    const waiting = this.#waiting()
    const at = ordered(waiting).findIndex((one) => one.id === run.id)
    return {
      ...rest,
      position: at < 0 ? null : at + 1,
      idleSince: run.state === 'running' ? idleSince(this.#watches.get(run.id) ?? null, this.#clock(), Math.min(QUIET_SHOWN_MS, this.options.idleMs ?? IDLE_MS)) : null,
      over: run.state === 'running' ? this.#overOf(run, this.#clock()) : null,
      waiting: run.state === 'queued' ? waitingSaid(run.id, waiting, this.#runningSeen(), this.options.busy(), this.#clock(), this.options.capacity()) : null,
    }
  }

  /** Every run: waiting in the order they start, then running, then finished, newest first. */
  list(): RunView[] {
    const waiting = ordered(this.#waiting())
    const running = this.#running().sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
    const finished = [...this.#runs.values()].filter((run) => ended(run.state)).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
    return [...waiting, ...running, ...finished].map((run) => this.view(run))
  }

  output(id: string, from: number, most?: number) {
    return readLog(logFile(logsDir(this.options.dir), id), from, most)
  }

  tail(id: string, lines?: number): string {
    return tailOf(logFile(logsDir(this.options.dir), id), lines)
  }

  /** Resolves with the run when it has ended, or when `ms` has passed, whichever is first. */
  wait(id: string, ms: number): Promise<Run | undefined> {
    return new Promise((resolve) => {
      const done = () => {
        const run = this.#runs.get(id)
        if (!run || ended(run.state)) {
          clearTimeout(timer)
          this.#waiters.delete(done)
          resolve(run)
        }
      }
      const timer = setTimeout(() => {
        this.#waiters.delete(done)
        resolve(this.#runs.get(id))
      }, Math.max(0, ms))
      this.#waiters.add(done)
      done()
    })
  }

  /**
   * Somebody was handed how this run came out. By the session that asked (`readByAsker`), its end is no longer news to
   * tell; by anybody else, the asker has still to hear it. A run that has not ended has no result to read. Answers
   * whether it counted.
   */
  read(id: string, by: Reader): boolean {
    const run = this.#runs.get(id)
    if (!run || !ended(run.state) || !readByAsker(run, by)) return false
    try {
      this.options.read?.(id)
    } catch {
      /* Telling is a courtesy: it never stops the queue. */
    }
    return true
  }

  /** Listen for any change. Returns the unlisten. */
  onChange(then: () => void): () => void {
    this.#waiters.add(then)
    return () => this.#waiters.delete(then)
  }

  /* ---- running ---- */

  /** Look at the machine and the runs: start what may start, and notice what ended unwatched. */
  tick(): void {
    const dir = this.options.dir
    /* A waiting run whose asker has gone (its CLI was killed, its shell closed): nobody will read it. */
    for (const run of this.#waiting()) {
      if (typeof run.asker.holder === 'number' && run.asker.holder > 0 && !alive(run.asker.holder)) {
        Object.assign(run, { state: 'cancelled', finishedAt: this.#clock(), why: 'The command that asked for it stopped waiting before it started.' })
        this.#env.delete(run.id)
        this.#changed(run)
        /* Dropped for good: the session that asked is told (`ended`, a report kept until it can be delivered), as for
           any other run that ended with nobody waiting on it. */
        this.#told(run)
      }
    }
    for (const run of this.#running()) {
      const log = logFile(logsDir(dir), run.id)
      capLog(log, LOG_MOST * 4)
      /* A run picked up after a restart has no process handle: its exit file says when it ends. */
      const code = exitOf(exitFile(exitDir(dir), run.id))
      if (code !== null) this.#end(run, code, null, true, endedAt(exitFile(exitDir(dir), run.id)))
      /* The run's whole process group, not just the shell's pid: a pid another process now has is not the run. */
      else if (run.pid !== null && !stillRuns(run)) {
        const late = exitOf(exitFile(exitDir(dir), run.id))
        if (late !== null) this.#end(run, late, null)
        else this.#lose(run)
      }
    }
    this.#lookAtIdle()
    this.#lookAtOvertime()
    const busy = this.options.busy()
    for (;;) {
      const waiting = this.#waiting()
      if (!waiting.length) break
      const decision = decide(waiting, this.#runningSeen(), busy, this.#clock(), this.options.capacity(), this.#settles())
      if (decision.start === null) break
      this.#start(this.#runs.get(decision.start)!, decision.overdue)
    }
    this.options.ticked?.()
  }

  /**
   * Look at what the running runs' processes use, at most every `SAMPLE_EVERY_MS`, without waiting for
   * the answer (a look is a `ps`). A run idle in its slot past the idle threshold frees its slot
   * (issue #60): stopped with its process group, said on the run, its session told, and the next run
   * starts. Nothing waits on a sleeping run — not a run in line, not an app restart.
   */
  #lookAtIdle(): void {
    const sampler = this.#sampler
    const now = this.#clock()
    const running = this.#running().filter((run) => run.pid !== null && !run.bee)
    for (const id of [...this.#watches.keys()]) {
      if (running.some((run) => run.id === id)) continue
      this.#watches.delete(id)
      this.#quiet.delete(id)
    }
    if (!sampler || this.#sampling || !running.length || now - this.#sampled < SAMPLE_EVERY_MS) return
    this.#sampled = now
    this.#sampling = true
    void sampler(running.map((run) => run.pid!)).then(
      (seen) => {
        this.#sampling = false
        if (!seen) return
        let changed = false
        let freed = false
        const at = this.#clock()
        for (const run of this.#running()) {
          const cpu = run.pid === null ? undefined : seen.get(run.pid)
          if (!cpu) continue
          /* Its output is activity: a run streaming another machine's work uses next to no CPU here. */
          const next = look(this.#watches.get(run.id) ?? null, cpu, at, this.output(run.id, 0, 0).size)
          this.#watches.set(run.id, next)
          const since = idleSince(next, at, this.options.idleMs)
          if (since !== null) {
            this.#stop(run, idleStopSaid(since, at))
            this.#told(run)
            freed = true
            continue
          }
          if (next.quietSince !== (this.#quiet.get(run.id) ?? null)) changed = true
          this.#quiet.set(run.id, next.quietSince)
        }
        if (freed) this.tick()
        else if (changed) {
          for (const waiter of [...this.#waiters]) waiter()
          this.options.changed?.()
        }
      },
      () => {
        this.#sampling = false
      },
    )
  }

  #overOf(run: Run, now: number): Over | null {
    return run.kind === 'restart' ? null : overOf(run.kind, run.startedAt, now, this.options.timeLimits, this.options.overGraceMs ?? OVER_GRACE_MS)
  }

  /**
   * A running run past its kind's time limit (issue #85): flagged once (its view says so, and the Inbox is
   * told), and stopped with its process group once it has gone the grace past it, said on the run, its
   * session told. A run that works but never ends is not idle in its slot, so this is what frees it.
   */
  #lookAtOvertime(): void {
    const now = this.#clock()
    for (const id of [...this.#over]) if (this.#runs.get(id)?.state !== 'running') this.#over.delete(id)
    for (const run of this.#running()) {
      const over = this.#overOf(run, now)
      if (!over) continue
      if (now >= over.stopAt) {
        this.#over.delete(run.id)
        this.#stop(run, overStopSaid(run.kind, over.limitMs, now - (run.startedAt ?? now)))
        this.#told(run)
        continue
      }
      if (this.#over.has(run.id)) continue
      this.#over.add(run.id)
      this.#changed(run)
    }
  }

  #start(run: Run, overdue: boolean): void {
    const env = this.#env.get(run.id)
    const now = this.#clock()
    run.startedAt = now
    run.overdue = overdue
    /* An app restart held behind the runs ahead of it: its turn is telling the host it may go. */
    if (run.kind === 'restart') {
      run.state = 'running'
      this.#changed(run)
      const release = this.options.release
      const told = run.hold && release ? release(run.hold, true) : Promise.resolve('Nothing here can tell Kehikot to restart.')
      void told
        .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
        .then((why) => {
          if (run.state !== 'running') return
          this.#end(run, why === null ? 0 : null, why === null ? 'Kehikot is restarting.' : `Kehikot did not restart: ${why}`)
          this.tick()
        })
      return
    }
    if (!env) {
      this.#end(run, null, 'Its environment was lost before it started.')
      return
    }
    try {
      if (!existsSync(run.cwd)) throw new Error(`${run.cwd} is not there any more.`)
      /* KEHIKOT_QUEUE_RUN: a `kehikot-queue run` inside this run runs at once instead of queueing behind it. */
      /* The project's pinned tools (`mise exec --`), and what the run's log is told of its environment first (#793). */
      const tools = run.bee
        ? { argv: beeCommand(this.options.dir, run.cwd, run.bee), said: `Bee ${run.bee}. If interrupted, check Bee before retrying.` }
        : withTools(run.argv, run.cwd, env)
      const log = logFile(logsDir(this.options.dir), run.id)
      const notes = [run.bee ? null : this.options.envNote?.(run) ?? null, tools.said].filter((one): one is string => !!one)
      if (notes.length) appendFileSync(log, notes.map((one) => `kehikot-queue: ${one}\n`).join(''), { mode: 0o600 })
      this.#paths.set(run.id, env.PATH ?? '')
      const started = this.#spawner.start({ argv: tools.argv, cwd: run.bee ? this.options.dir : run.cwd, env: run.bee ? beeEnv() : { ...env, KEHIKOT_QUEUE_RUN: run.id }, log, exit: exitFile(exitDir(this.options.dir), run.id) })
      run.state = 'running'
      run.pid = started.pid
      if (started.group) run.group = true
      this.#env.delete(run.id)
      this.#changed(run)
      void started.exited.then(
        (code) => {
          if (run.state === 'running') this.#end(run, code, null)
          this.tick()
        },
        (error: unknown) => {
          if (run.state === 'running') this.#end(run, null, `It could not be run: ${error instanceof Error ? error.message : String(error)}`)
          this.tick()
        },
      )
    } catch (error) {
      this.#env.delete(run.id)
      this.#end(run, null, `It could not be started: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  #end(run: Run, code: number | null, why: string | null, tell = true, at: number | null = null): void {
    const unknown = run.bee && run.state === 'running' && code !== 0 && code !== 17
    if (unknown) {
      why = beeUnknown
      code = null
    }
    run.state = unknown ? 'lost' : code === 0 ? 'passed' : 'failed'
    run.exit = code
    run.why = why
    run.finishedAt = at ?? this.#clock()
    run.pid = run.pid ?? null
    capLog(logFile(logsDir(this.options.dir), run.id))
    /* A program not found, or the wrong runtime: the environment, not the work, named with the PATH it ran with (#793). */
    const path = this.#paths.get(run.id)
    this.#paths.delete(run.id)
    const missing = why === null && path !== undefined ? missingToolSaid(code, this.tail(run.id, 60), run.argv, path) : null
    if (missing) run.why = missing
    /* A run that failed at once usually says why in its first lines: a fault in the folder, not the work (issue #28). */
    else if (code !== 0 && why === null && run.startedAt !== null && run.finishedAt - run.startedAt <= FAST_MS) {
      const said = signatureOf(this.tail(run.id, 60))
      if (said) run.why = `It failed ${Math.max(0, Math.round((run.finishedAt - run.startedAt) / 1000))} s after it started, which looks like the folder, not the work: ${said}`
    }
    if (tell) this.#changed(run)
    this.#told(run)
  }

  /**
   * A run whose process ended without reporting (killed whole, so no exit file; or a process the
   * queue was never told the end of): it is not running, so it must not hold a slot. Marked `lost`,
   * said in words, and the next waiting run starts at once.
   */
  #lose(run: Run): void {
    Object.assign(run, { state: 'lost', exit: null, why: run.bee ? beeUnknown : LOST_WHY, finishedAt: this.#clock() })
    capLog(logFile(logsDir(this.options.dir), run.id))
    this.#changed(run)
    this.#told(run)
  }

  /** Tell `ended` once about a run that ended. */
  #told(run: Run): void {
    try {
      this.options.ended?.(run)
    } catch {
      /* Telling is a courtesy: it never stops the queue. */
    }
  }

  #changed(run: Run): void {
    /* A run that ended may push the oldest past what is kept (`KEPT_FINISHED`, `LOG_DAYS`): pruned now, not
       only when the queue starts again, so a queue that runs for weeks keeps no more than a fresh one. */
    if (ended(run.state)) this.#prune()
    this.#follow()
    this.#save()
    if (this.options.publish && run.project) this.options.publish(run.project, this.resultsFor(run.project))
    for (const waiter of [...this.#waiters]) waiter()
    this.options.changed?.()
  }

  /** One project's runs, as the protocol's run results, oldest first. */
  resultsFor(project: string): RunResult[] {
    return [...this.#runs.values()]
      .filter((run) => run.project === project)
      .sort((a, b) => a.queuedAt - b.queuedAt)
      .slice(-LIMITS.RUNS)
      .map((run) => ({
        id: run.id,
        label: run.label,
        kind: publishedKind(run.kind),
        refs: run.refs,
        epic: run.epic,
        // Older readers still supersede an earlier pass. New readers can distinguish lost work.
        ...(run.state === 'lost' ? { outcomeUnknown: true } : {}),
        state: run.state === 'lost' ? 'cancelled' : run.state,
        queuedAt: run.queuedAt,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        exit: run.exit,
      }))
  }
}
