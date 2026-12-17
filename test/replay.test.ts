import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { messageReadResult, type DeliveryState } from 'kehikot-module-protocol'
import { messageDelivery } from 'kehikot-module-protocol/serve'

import { noticeFor } from '../doors.ts'
import type { Run } from '../queue/queue.ts'
import { GIVE_UP_MS, READ_WINDOW_MS, Reports, RETRY_MS, type Sent, type TakenBack } from '../queue/reports.ts'

/*
 * Jalez/kehikko#1066: a session queued several jobs, read their results while it worked, and was then woken once for
 * each of them after it had said it was done. The whole path, replayed: Queue's reports, a host that keeps messages as
 * Kehikot's does, the protocol's own delivery into the session, and the turns the session has because of it.
 */

const A = 'A'.repeat(32)
const B = 'B'.repeat(32)
const MINUTE = 60_000

const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Kehikot's messages to one session each: kept in order, handed once, taken back only while not handed, one per key. */
function host(clock: () => number) {
  const kept: Array<{ id: number; token: string; body: string; at: number; gone: boolean }> = []
  const cursor = new Map<string, number>()
  const keys = new Map<string, number>()
  const unread = (token: string) => kept.filter((one) => one.token === token && !one.gone && one.id > (cursor.get(token) ?? 0))
  const wire = (token: string, some: typeof kept, left: number) =>
    messageReadResult.parse({
      messages: some.map((one) => ({
        id: one.id, at: new Date(one.at).toISOString(), body: one.body, kind: 'report', thread: null, to: { session: { module: 'kehikot.codex', session: token.slice(0, 8) } },
        from: { module: 'kehikot.queue', name: 'Queue', session: null, place: { epic: null, parts: [], kehikko: null } },
      })),
      unread: left, you: { module: 'kehikot.codex', session: token.slice(0, 8), place: { epic: null, parts: [], kehikko: null } },
    })
  const state = { away: false, loseAnswers: false, old: false }
  return {
    kept, state, unread,
    async send(token: string, body: string, key: string): Promise<Sent> {
      if (state.away) return { told: 'refused', id: null }
      let id = keys.get(key)
      if (id === undefined) {
        id = kept.length + 1
        kept.push({ id, token, body, at: clock(), gone: false })
        keys.set(key, id)
      }
      return state.loseAnswers ? { told: 'refused', id: null } : { told: 'told', id }
    },
    async takeBack(token: string, id: number): Promise<TakenBack> {
      if (state.away) return 'away'
      if (state.old) return 'handed'
      const one = kept.find((each) => each.id === id && each.token === token)
      if (!one || (cursor.get(token) ?? 0) >= id) return 'handed'
      one.gone = true
      return 'taken'
    },
    async read(token: string, take: boolean) {
      const all = unread(token)
      const some = take ? all.slice(0, 8) : all
      if (take && some.length) cursor.set(token, some.at(-1)!.id)
      return { ok: true as const, data: wire(token, some, take ? all.length - some.length : all.length) }
    },
  }
}

/**
 * A session and everything that reaches it. `queued`: as it was in 0.24.0, its program is typed into while it works and
 * runs each line as a turn of its own after the turn; and no report is ever taken back.
 */
function world(options: { queued?: boolean; file?: string } = {}) {
  let now = Date.parse('2026-12-17T16:24:00.000Z')
  const timers: Array<{ at: number; then: () => void; gone: boolean }> = []
  const kehikot = host(() => now)
  const make = () =>
    new Reports(
      {
        clock: () => now,
        send: kehikot.send,
        ...(options.queued ? {} : { takeBack: kehikot.takeBack }),
        ...(options.file ? { file: options.file } : {}),
        later: (then, ms) => {
          const timer = { at: now + ms, then, gone: false }
          timers.push(timer)
          return { cancel: () => (timer.gone = true) }
        },
      },
      noticeFor,
    )
  const state = { reports: make() }
  const sessions = new Map<string, { state: DeliveryState; turns: string[]; lines: string[] }>()
  const session = (token: string) => {
    if (!sessions.has(token)) sessions.set(token, { state: 'busy', turns: [], lines: [] })
    return sessions.get(token)!
  }
  session(A)
  const delivery = messageDelivery({
    module: 'kehikot.codex',
    queues: options.queued === true,
    sessions: () => [...sessions].map(([token, one]) => ({ key: token, token, own: true, state: one.state, wake: true, act: true })),
    type: (key, text) => {
      const one = session(key)
      if (one.state === 'busy' && !options.queued) return false
      ;(one.state === 'busy' ? one.lines : one.turns).push(text)
      return true
    },
    now: () => now,
    read: kehikot.read,
    safetyEveryMs: 1_000,
  })
  /** Time goes by, a second at a time: timers fire and the delivery looks. */
  async function pass(ms: number) {
    const until = now + ms
    while (now < until) {
      now = Math.min(until, now + 1_000)
      for (const timer of timers.filter((one) => !one.gone && one.at <= now)) {
        timer.gone = true
        timer.then()
      }
      for (let i = 0; i < 12; i++) await Promise.resolve()
      await Bun.sleep(0)
      await delivery.tick()
    }
  }
  let n = 0
  return {
    kehikot, pass, session,
    get reports() {
      return state.reports
    },
    /** Queue stops, and starts again from what it kept. */
    restart() {
      for (const timer of timers) timer.gone = true
      state.reports = make()
    },
    /** A run the session asked for ends now. */
    ends(label: string, how: 'passed' | 'failed' = 'passed', token = A): Run {
      const run = {
        id: `r${++n}`, key: 'k', label, kind: 'verify', refs: [], epic: null, project: null, argv: ['bun', 'test'], cwd: '/work/one',
        asker: { via: 'mcp', said: 'a session', token, conversation: token.slice(0, 8) }, origin: null, state: how, why: null, pri: 0, rank: 0,
        queuedAt: now - 2000, startedAt: now - 1000, finishedAt: now, exit: how === 'passed' ? 0 : 1, pid: null, overdue: false, expect: null,
      } as Run
      state.reports.ended(run)
      return run
    },
    /** The turn ends: what its program had queued is run now, a turn each. */
    done(token = A) {
      const one = session(token)
      one.state = 'idle'
      one.turns.push(...one.lines.splice(0))
    },
  }
}
const fileIn = () => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-replay-'))
  made.push(dir)
  return join(dir, 'reports.json')
}

/** The issue's sequence: four jobs end a minute or less apart and are reported; two are read with queue_wait and two in their logs; a last suite is waited for; the task is done. */
async function issue(w: ReturnType<typeof world>, logsSaid: boolean) {
  const runs: Run[] = []
  for (const label of ['unit', 'types', 'e2e', 'lint']) {
    await w.pass(40_000)
    runs.push(w.ends(label))
  }
  await w.pass(READ_WINDOW_MS + 5_000)
  w.reports.read(runs[0]!.id)
  w.reports.read(runs[1]!.id)
  if (logsSaid) for (const run of runs.slice(2)) w.reports.read(run.id)
  const last = w.ends('the whole suite')
  w.reports.read(last.id)
  await w.pass(5_000)
  w.done()
  await w.pass(10 * MINUTE)
  return w.session(A).turns
}

/** Redundant turns on the issue's sequence. They only go down. */
const REPLAY_WAKES = { before: 4, logsNotSaid: 1, now: 0 }

describe('the issue’s sequence', () => {
  test('as it was: four turns, one for each job it had read', async () => {
    expect(await issue(world({ queued: true }), true)).toHaveLength(REPLAY_WAKES.before)
  })
  test('now: none', async () => {
    expect(await issue(world(), true)).toHaveLength(REPLAY_WAKES.now)
  })
  test('two results read in their logs and nothing said of it: one turn, one line, of those two alone', async () => {
    const turns = await issue(world(), false)
    expect(turns).toHaveLength(REPLAY_WAKES.logsNotSaid)
    expect(turns[0]).toContain('2 runs finished: 2 passed ("e2e" r3, "lint" r4)')
    expect(turns[0]!.trim().split('\n')).toHaveLength(1)
  })
})

describe('what is still told, and when', () => {
  test('a failure nobody read wakes a session at its prompt as soon as its read window ends', async () => {
    const w = world()
    w.done()
    await w.pass(10_000)
    w.ends('unit', 'failed')
    await w.pass(READ_WINDOW_MS + 5_000)
    expect(w.session(A).turns).toHaveLength(1)
    expect(w.session(A).turns[0]).toContain('Run "unit" failed')
  })
  test('an older failure is told although a newer run was read', async () => {
    const w = world()
    w.ends('old', 'failed')
    await w.pass(READ_WINDOW_MS + 1_000)
    w.reports.read(w.ends('new').id)
    w.done()
    await w.pass(MINUTE)
    expect(w.session(A).turns).toHaveLength(1)
    expect(w.session(A).turns[0]).toContain('Run "old" failed')
  })
  test('runs that end one after another in a long turn are one line after it, the failure first, however long ago', async () => {
    const w = world()
    w.ends('first', 'failed')
    for (const label of ['second', 'third']) {
      await w.pass(GIVE_UP_MS)
      w.ends(label)
    }
    await w.pass(READ_WINDOW_MS + 1_000)
    expect(w.kehikot.unread(A)).toHaveLength(1)
    w.done()
    await w.pass(MINUTE)
    expect(w.session(A).turns).toHaveLength(1)
    expect(w.session(A).turns[0]).toContain('3 runs finished: 1 failed ("first" r1); 2 passed ("second" r2, "third" r3).')
  })
  test('what the session was told stands: the next line is only of what came after', async () => {
    const w = world()
    w.ends('first', 'failed')
    await w.pass(READ_WINDOW_MS + 1_000)
    /* Told between its tool calls, in the same turn. */
    await w.kehikot.read(A, true)
    w.ends('second', 'failed')
    await w.pass(READ_WINDOW_MS + 1_000)
    w.done()
    await w.pass(MINUTE)
    expect(w.session(A).turns).toHaveLength(1)
    expect(w.session(A).turns[0]).toContain('Run "second" failed')
    expect(w.session(A).turns[0]).not.toContain('first')
  })
  test('one session reading its result leaves another session’s report alone', async () => {
    const w = world()
    w.session(B)
    const mine = w.ends('mine', 'failed')
    w.ends('theirs', 'failed', B)
    await w.pass(READ_WINDOW_MS + 1_000)
    w.reports.read(mine.id)
    await w.pass(2_000)
    w.done(A)
    w.done(B)
    await w.pass(MINUTE)
    expect(w.session(A).turns).toEqual([])
    expect(w.session(B).turns).toHaveLength(1)
    expect(w.session(B).turns[0]).toContain('"theirs"')
  })
})

describe('races, restarts and a host that is away', () => {
  test('read while its report is being sent: taken back at once', async () => {
    const w = world()
    const run = w.ends('unit')
    const send = w.kehikot.send
    w.reports.options.send = async (...args) => {
      const sent = await send(...args)
      w.reports.read(run.id)
      return sent
    }
    await w.pass(READ_WINDOW_MS + 3_000)
    w.done()
    await w.pass(MINUTE)
    expect(w.kehikot.kept).toHaveLength(1)
    expect(w.session(A).turns).toEqual([])
  })
  test('read in the last moment of the turn: not woken', async () => {
    const w = world()
    const run = w.ends('unit')
    await w.pass(READ_WINDOW_MS + 3_000)
    w.reports.read(run.id)
    w.done()
    await w.pass(MINUTE)
    expect(w.session(A).turns).toEqual([])
  })
  test('Queue restarted after it was sent: reading the result still takes it back', async () => {
    const w = world({ file: fileIn() })
    const run = w.ends('unit')
    await w.pass(READ_WINDOW_MS + 3_000)
    expect(w.kehikot.unread(A)).toHaveLength(1)
    w.restart()
    w.reports.read(run.id)
    await w.pass(2_000)
    w.done()
    await w.pass(MINUTE)
    expect(w.session(A).turns).toEqual([])
  })
  test('Queue restarted before it was sent: told once, after', async () => {
    const w = world({ file: fileIn() })
    w.ends('unit', 'failed')
    await w.pass(10_000)
    w.restart()
    w.done()
    await w.pass(3 * MINUTE)
    expect(w.session(A).turns).toHaveLength(1)
  })
  test('the answer to a report is lost, and Queue restarts: the same report, not a second one', async () => {
    const w = world({ file: fileIn() })
    w.kehikot.state.loseAnswers = true
    w.ends('unit', 'failed')
    await w.pass(READ_WINDOW_MS + 3_000)
    w.restart()
    w.kehikot.state.loseAnswers = false
    await w.pass(RETRY_MS * 3)
    w.done()
    await w.pass(5 * MINUTE)
    expect(w.kehikot.kept).toHaveLength(1)
    expect(w.session(A).turns).toHaveLength(1)
  })
  test('Queue restarts between taking a report back and sending the new one: nothing unread is lost', async () => {
    const w = world({ file: fileIn() })
    w.ends('first', 'failed')
    await w.pass(READ_WINDOW_MS + 1_000)
    w.ends('second')
    w.reports.options.send = () => new Promise(() => {})
    await w.pass(READ_WINDOW_MS + 1_000)
    expect(w.kehikot.unread(A)).toEqual([])
    w.restart()
    w.done()
    await w.pass(MINUTE)
    expect(w.session(A).turns).toHaveLength(1)
    expect(w.session(A).turns[0]).toContain('"first"')
    expect(w.session(A).turns[0]).toContain('"second"')
  })
  test('Kehikot away when the result is read: taken back once it is there again', async () => {
    const w = world()
    const run = w.ends('unit')
    await w.pass(READ_WINDOW_MS + 1_000)
    w.kehikot.state.away = true
    w.reports.read(run.id)
    await w.pass(10_000)
    w.kehikot.state.away = false
    await w.pass(RETRY_MS * 2)
    w.done()
    await w.pass(MINUTE)
    expect(w.session(A).turns).toEqual([])
  })
  test('a Kehikot too old to take one back: told as before, all of it in one turn', async () => {
    const w = world()
    w.kehikot.state.old = true
    for (const label of ['one', 'two', 'three']) {
      w.ends(label, 'failed')
      await w.pass(READ_WINDOW_MS + 1_000)
    }
    w.done()
    await w.pass(5 * MINUTE)
    expect(w.session(A).turns).toHaveLength(1)
    for (const label of ['one', 'two', 'three']) expect(w.session(A).turns[0]).toContain(`"${label}"`)
  })
})
