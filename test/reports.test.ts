import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { LIMITS } from 'kehikot-module-protocol'

import { mcp, noticeFor } from '../doors.ts'
import { Queue, type Ask, type Run } from '../queue/queue.ts'
import { GATHER_MS, GIVE_UP_MS, READ_WINDOW_MS, Reports, RETRY_MOST_MS, RETRY_MS, STALE_MS, awaySaid, retryAfter, countsSaid, type Told } from '../queue/reports.ts'

/*
 * A run's report goes to the session that asked only when nobody read the result: never for a run
 * someone waited on or read within the window, once, promptly, one message per session, never a backlog.
 */

const PLACE = 'P'.repeat(32)
const OTHER = 'O'.repeat(32)

/** A clock and timers the test moves by hand. */
function harness(answer: Told = 'told') {
  let now = 1_000_000
  const timers: Array<{ at: number; then: () => void; gone: boolean }> = []
  const sent: Array<{ token: string; body: string }> = []
  let told = answer
  const reports = new Reports(
    {
      clock: () => now,
      send: async (token, body) => {
        sent.push({ token, body })
        return told
      },
      later: (then, ms) => {
        const timer = { at: now + ms, then, gone: false }
        timers.push(timer)
        return { cancel: () => (timer.gone = true) }
      },
    },
    noticeFor,
  )
  /** Move the clock on, firing each timer that comes due, and let the sends settle. */
  const pass = async (ms: number) => {
    const until = now + ms
    for (;;) {
      const next = timers.filter((one) => !one.gone && one.at <= until).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      next.gone = true
      now = Math.max(now, next.at)
      next.then()
      await Bun.sleep(0)
    }
    now = until
    await Bun.sleep(0)
  }
  return { reports, sent, pass, now: () => now, answer: (one: Told) => (told = one), armed: () => timers.filter((one) => !one.gone).length }
}

let n = 0
const runOf = (over: Partial<Run> = {}, at = 1_000_000): Run => ({
  id: `r${++n}`, key: 'k', label: 'unit', kind: 'verify', refs: [], epic: null, project: null, argv: ['bun', 'test'], cwd: '/work/accept-steady',
  asker: { via: 'mcp', said: 'a session', token: PLACE, conversation: 'c1' }, origin: null, state: 'failed', why: null, pri: 0, rank: 0,
  queuedAt: at - 2000, startedAt: at - 1000, finishedAt: at, exit: 1, pid: null, overdue: false, expect: null, ...over,
})

describe('who is told', () => {
  test('a run somebody waited on as it ended is never reported', async () => {
    const h = harness()
    h.reports.ended(runOf(), true)
    await h.pass(GIVE_UP_MS)
    expect(h.sent).toEqual([])
    expect(h.armed()).toBe(0)
  })
  test('a run asked with no place is never reported', async () => {
    const h = harness()
    h.reports.ended(runOf({ asker: { via: 'cli', said: 'a shell', token: null, conversation: null } }), false)
    await h.pass(GIVE_UP_MS)
    expect(h.sent).toEqual([])
  })
  test('a result read within the window is not reported, and nothing stays armed', async () => {
    const h = harness()
    const run = runOf()
    h.reports.ended(run, false)
    await h.pass(READ_WINDOW_MS - 1000)
    h.reports.read(run.id)
    await h.pass(GIVE_UP_MS)
    expect(h.sent).toEqual([])
    expect(h.reports.held()).toEqual([])
    expect(h.armed()).toBe(0)
  })
  test('a result nobody read is reported once, as soon as the window ends, in its own line', async () => {
    const h = harness()
    const run = runOf()
    h.reports.ended(run, false)
    await h.pass(READ_WINDOW_MS - 1)
    expect(h.sent).toEqual([])
    await h.pass(1)
    expect(h.sent).toEqual([{ token: PLACE, body: noticeFor(run) }])
    await h.pass(GIVE_UP_MS)
    expect(h.sent).toHaveLength(1)
    /* Read after it was told: nothing more. */
    h.reports.read(run.id)
    expect(h.sent).toHaveLength(1)
  })
})

describe('one message per session', () => {
  test('reports due together are one message; another session gets its own', async () => {
    const h = harness()
    const a = runOf({ label: 'a', state: 'passed', exit: 0 })
    const b = runOf({ label: 'b' })
    const c = runOf({ label: 'c', asker: { via: 'mcp', said: 'a session', token: OTHER, conversation: 'c2' } })
    h.reports.ended(a, false)
    await h.pass(GATHER_MS / 2)
    h.reports.ended(b, false)
    h.reports.ended(c, false)
    await h.pass(READ_WINDOW_MS)
    expect(h.sent.map((one) => one.token).sort()).toEqual([OTHER, PLACE])
    const mine = h.sent.find((one) => one.token === PLACE)!.body
    expect(mine).toBe(`${noticeFor(a)}\n${noticeFor(b)}`)
    expect(h.sent.find((one) => one.token === OTHER)!.body).toBe(noticeFor(c))
  })
  test('too many for one message: the rest folded into one line of counts', () => {
    const many = Array.from({ length: 40 }, (_, i) => runOf({ label: `run number ${i}`, state: i % 2 ? 'passed' : 'failed' }))
    const h = harness()
    for (const run of many) h.reports.ended(run, false)
    return h.pass(READ_WINDOW_MS).then(() => {
      expect(h.sent).toHaveLength(1)
      const body = h.sent[0]!.body
      expect(body.length).toBeLessThanOrEqual(LIMITS.MESSAGE_BODY)
      expect(body.split('\n').at(-1)).toMatch(/^And \d+ more runs finished: \d+ failed, \d+ passed — queue_status$/)
    })
  })
})

describe('never a backlog', () => {
  test('runs that ended long before they could be told are one line, not one each', async () => {
    const h = harness()
    const old = [runOf({}, h.now() - STALE_MS - 60_000), runOf({ state: 'passed', exit: 0 }, h.now() - STALE_MS - 30_000), runOf({}, h.now() - STALE_MS - 1)]
    for (const run of old) h.reports.ended(run, false)
    await h.pass(READ_WINDOW_MS)
    expect(h.sent).toEqual([{ token: PLACE, body: '3 runs finished while you were away: 2 failed, 1 passed — queue_status' }])
  })
  test('a fresh one with old ones: its own line, and the old ones counted', async () => {
    const h = harness()
    const old = runOf({}, h.now() - STALE_MS - 60_000)
    const fresh = runOf({ label: 'fresh' })
    h.reports.ended(old, false)
    h.reports.ended(fresh, false)
    await h.pass(READ_WINDOW_MS)
    expect(h.sent[0]!.body).toBe(`${noticeFor(fresh)}\nAnd 1 more run finished: 1 failed — queue_status`)
  })
  test('past the give-up age, dropped without a word', async () => {
    const h = harness()
    h.reports.ended(runOf({}, h.now() - GIVE_UP_MS), false)
    await h.pass(READ_WINDOW_MS)
    expect(h.sent).toEqual([])
    expect(h.reports.held()).toEqual([])
  })
  test('a report the host did not take is tried again, waiting twice as long each time, until the run is too old; one it cannot deliver is dropped at once', async () => {
    const h = harness('refused')
    const run = runOf({}, 1_000_000)
    h.reports.ended(run, false)
    await h.pass(READ_WINDOW_MS)
    expect(h.sent).toHaveLength(1)
    /* Kehikot away for its update (about 3 minutes): tried after 30 s, 60 s and 120 s, so still told when it is back. */
    await h.pass(retryAfter(0) + retryAfter(1) + retryAfter(2))
    expect(h.sent).toHaveLength(4)
    expect([retryAfter(0), retryAfter(1), retryAfter(2), retryAfter(9)]).toEqual([RETRY_MS, 2 * RETRY_MS, 4 * RETRY_MS, RETRY_MOST_MS])
    h.answer('told')
    await h.pass(retryAfter(3))
    expect(h.sent).toHaveLength(5)
    expect(h.reports.held()).toEqual([])

    const late = harness('refused')
    late.reports.ended(runOf({}, 1_000_000), false)
    await late.pass(GIVE_UP_MS + RETRY_MOST_MS * 2)
    expect(late.reports.held()).toEqual([])
    const tries = late.sent.length
    await late.pass(RETRY_MOST_MS * 3)
    expect(late.sent).toHaveLength(tries)

    const g = harness('gone')
    g.reports.ended(runOf(), false)
    await g.pass(READ_WINDOW_MS + RETRY_MS * 5)
    expect(g.sent).toHaveLength(1)
  })
  test('read while a retry waits: not tried again', async () => {
    const h = harness('refused')
    const run = runOf()
    h.reports.ended(run, false)
    await h.pass(READ_WINDOW_MS)
    h.reports.read(run.id)
    await h.pass(RETRY_MS * 5)
    expect(h.sent).toHaveLength(1)
  })
})

describe('the words', () => {
  test('counts in a fixed order', () => {
    expect(countsSaid([{ state: 'passed' }, { state: 'failed' }, { state: 'passed' }, { state: 'lost' }])).toBe('1 failed, 2 passed, 1 lost')
    expect(awaySaid([{ state: 'cancelled' }])).toBe('1 run finished while you were away: 1 cancelled — queue_status')
  })
})

describe('reading takes the report back, wherever it is read', () => {
  const made: string[] = []
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
  })
  const ask = (argv: string[]): Ask => ({
    argv, cwd: tmpdir(), env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, kind: 'verify', label: 'unit', refs: [], epic: null, project: null,
    asker: { via: 'mcp', said: 'a test', token: PLACE, conversation: 'c1' },
  })
  const queueWith = (read: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-reports-'))
    made.push(dir)
    return new Queue({ dir, capacity: () => ({ most: 2, idleAbove: 30, waitMs: 600_000 }), busy: () => ({ load: 0, idle: null, pressure: null }), read: (id) => read.push(id) })
  }
  const call = async (q: Queue, name: string, args: Record<string, unknown>) => {
    const reply = await mcp({ id: 1, method: 'tools/call', params: { name, arguments: args } }, new URLSearchParams(), q)
    return (reply.body as { result: { content: { text: string }[] } }).result.content[0]!.text
  }

  test('queue_wait after the end reads it', async () => {
    const read: string[] = []
    const q = queueWith(read)
    const run = q.enqueue(ask(['sh', '-c', 'exit 1']))
    await q.wait(run.id, 5000)
    expect(read).toEqual([])
    expect(await call(q, 'queue_wait', { id: run.id, timeout_seconds: 1 })).toContain('failed')
    expect(read).toEqual([run.id])
    q.stop()
  })
  test('queue_status with its id reads it once it ended, not while it runs; the whole list reads nothing', async () => {
    const read: string[] = []
    const q = queueWith(read)
    const run = q.enqueue(ask(['sh', '-c', 'sleep 0.3']))
    await call(q, 'queue_status', { id: run.id })
    expect(read).toEqual([])
    await q.wait(run.id, 5000)
    await call(q, 'queue_status', {})
    expect(read).toEqual([])
    await call(q, 'queue_status', { id: run.id })
    expect(read).toEqual([run.id])
    q.stop()
  })
  test('a CLI following it (watch) reads it', () => {
    const read: string[] = []
    const q = queueWith(read)
    q.watch('r-any')()
    expect(read).toEqual(['r-any'])
    q.stop()
  })
  test('end to end: a sub-agent that reads its run leaves nothing in its parent; one that does not is told once', async () => {
    const h = harness()
    const dir = mkdtempSync(join(tmpdir(), 'queue-reports-'))
    made.push(dir)
    const q = new Queue({ dir, capacity: () => ({ most: 2, idleAbove: 30, waitMs: 600_000 }), busy: () => ({ load: 0, idle: null, pressure: null }), ended: (run, watched) => h.reports.ended(run, watched), read: (id) => h.reports.read(id) })
    const readIt = q.enqueue(ask(['sh', '-c', 'exit 1']))
    const leftIt = q.enqueue(ask(['sh', '-c', 'exit 0']))
    await q.wait(readIt.id, 5000)
    await q.wait(leftIt.id, 5000)
    await call(q, 'queue_wait', { id: readIt.id, timeout_seconds: 1 })
    await h.pass(READ_WINDOW_MS + GATHER_MS)
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]!.body).toBe(noticeFor(q.get(leftIt.id)!))
    q.stop()
  })
})
