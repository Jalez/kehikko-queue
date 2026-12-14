import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runSaid } from '../doors.ts'
import { inboxItems } from '../src/inbox.ts'
import { OVER_GRACE_MS, overSaid, staleHoldSaid, TIME_LIMITS_MS } from '../queue/overtime.ts'
import { Queue, type Ask } from '../queue/queue.ts'
import { alive } from '../queue/runner.ts'
import { decide, RESTART_WAIT_MS, waitingSaid } from '../queue/schedule.ts'
import type { Busy } from '../queue/busy.ts'

/*
 * Issue #85: one hung run held the whole queue. It ran for hours with no limit, and an app restart
 * queued behind it waited for it, so nothing after the restart started either; and that restart was
 * for a version Kehikot was already on.
 *
 * - A restart barrier waits for running runs only up to `RESTART_WAIT_MS`: then it goes, and the runs
 *   still running carry on through it in their own process groups.
 * - A held restart this module finds when Kehikot started it again after an app restart is dropped:
 *   the restart it was held for has happened, and the host that held it is gone.
 * - A run over its kind's time limit is flagged (its view, queue_status, the Inbox), and stopped once
 *   it has gone `OVER_GRACE_MS` past it.
 */
const MIN = 60_000
const CALM: Busy = { load: 0, idle: null, pressure: null }
const capacity = { most: 4, idleAbove: 30, waitMs: 10 * MIN }
const at = (id: string, kind: string, rank: number) => ({ id, kind, pri: 1, rank, queuedAt: rank })
const KEHIKOT = { via: 'mcp' as const, said: 'Kehikot itself', token: null, conversation: null }
const TOKEN = 'abcdefghij0123456789'

describe('the schedule: a restart barrier waits only so long', () => {
  const waiting = [at('r', 'restart', 0), at('b', 'verify', 1)]
  const hung = [{ kind: 'verify', id: 'r1', label: 'bun test' }]

  test('it waits for a working run up to its limit, and then goes anyway', () => {
    expect(RESTART_WAIT_MS).toBeGreaterThanOrEqual(10 * MIN)
    expect(RESTART_WAIT_MS).toBeLessThanOrEqual(60 * MIN)
    expect(decide(waiting, hung, CALM, RESTART_WAIT_MS - 1, capacity)).toMatchObject({ start: null })
    expect(decide(waiting, hung, CALM, RESTART_WAIT_MS, capacity)).toEqual({ start: 'r', overdue: true })
    /* The person's own limit, when the capacity says one. */
    expect(decide(waiting, hung, CALM, 5 * MIN, { ...capacity, restartWaitMs: 5 * MIN })).toEqual({ start: 'r', overdue: true })
  })

  test('its line says when it goes anyway', () => {
    expect(waitingSaid('r', waiting, hung, CALM, 4 * MIN, { ...capacity, restartWaitMs: 15 * MIN })).toBe('Next: restarts Kehikot when "bun test" (r1) finishes, or in 11 minutes anyway; what is running then carries on.')
    expect(waitingSaid('b', waiting, hung, CALM, 4 * MIN, { ...capacity, restartWaitMs: 15 * MIN })).toContain('the restart goes in 11 minutes anyway')
  })
})

describe('a held restart Kehikot has already done', () => {
  test('the words: the version it is on, or that it restarted', () => {
    expect(staleHoldSaid('Restart Kehikot to update to 0.13.0', { reason: 'app-update', version: '0.13.0' })).toBe('Dropped: Kehikot is already on 0.13.0, the version this restart was for.')
    expect(staleHoldSaid('Restart Kehikot to update to 0.12.4', { reason: 'app-update', version: '0.13.0' })).toBe('Dropped: Kehikot is already on 0.13.0, the version this restart was for.')
    expect(staleHoldSaid('Restart Kehikot', { reason: 'app-restart', version: null })).toBe('Dropped: Kehikot restarted after this was asked for, so this restart is done.')
    expect(staleHoldSaid('Restart Kehikot to update to 0.14.0', { reason: 'app-update', version: '0.13.0' })).toBe('Dropped: Kehikot restarted after this was asked for; to update to 0.14.0, ask Kehikot again.')
    /* Started again for any other reason (this module updated, a crash): nothing is known of the app, kept. */
    expect(staleHoldSaid('Restart Kehikot to update to 0.13.0', { reason: 'module-update', version: '0.20.30' })).toBeNull()
    expect(staleHoldSaid('Restart Kehikot to update to 0.13.0', { reason: null, version: null })).toBeNull()
  })
})

describe('the queue', () => {
  const made: string[] = []
  const queues: Queue[] = []
  afterEach(() => {
    for (const q of queues.splice(0)) {
      for (const run of q.list()) if (run.state === 'running' || run.state === 'queued') q.cancel(run.id, { person: true })
      q.stop()
    }
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
  })
  const scratch = () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-hung-'))
    made.push(dir)
    return dir
  }

  function setUp(over: Partial<ConstructorParameters<typeof Queue>[0]> = {}) {
    let now = 1_000_000
    const told: { id: string; why: string | null }[] = []
    const released: boolean[] = []
    const q = new Queue({
      dir: scratch(),
      capacity: () => capacity,
      busy: () => CALM,
      clock: () => now,
      sampler: null,
      ended: (run) => told.push({ id: run.id, why: run.why }),
      release: async (_token, go) => (released.push(go), null),
      ...over,
    })
    queues.push(q)
    const ask = (label: string, kind: Ask['kind'] = 'verify', project: string | null = null): Ask => ({
      argv: ['sh', '-c', 'sleep 60'],
      cwd: tmpdir(),
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      kind,
      label,
      refs: [],
      epic: null,
      project,
      asker: { via: 'mcp', said: 'an agent session', token: 'tok-long-enough-token-0123456789', conversation: 'c1' },
    })
    const step = async (ms = MIN) => {
      now += ms
      q.tick()
      await Bun.sleep(10)
    }
    return { q, ask, step, told, released, now: () => now }
  }

  test('a restart behind a run that never ends goes after its limit; the run carries on, and the runs behind start', async () => {
    const { q, ask, step, released } = setUp({ capacity: () => ({ ...capacity, restartWaitMs: 5 * MIN }) })
    const hung = q.enqueue(ask('bun test', 'task'))
    expect(hung.state).toBe('running')
    expect(q.hold(TOKEN, 'Restart Kehikot to update to 0.13.0', KEHIKOT)).toMatchObject({ held: true })
    const behind = q.enqueue(ask('later', 'task'))
    expect(q.get(behind.id)!.state).toBe('queued')
    for (let i = 0; i < 4; i++) await step()
    expect(released).toEqual([])
    await step()
    for (let i = 0; i < 20 && !released.length; i++) await Bun.sleep(10)
    expect(released).toEqual([true])
    expect(q.get(hung.id)!.state).toBe('running')
    /* The restart was let go (here the host took it and this queue lives on): the line behind it moves. */
    await step(0)
    expect(q.get(behind.id)!.state).toBe('running')
  })

  test('a held restart found when Kehikot started this module after updating to that version is dropped, and nothing waits behind it', () => {
    const dir = scratch()
    mkdirSync(dir, { recursive: true })
    const old = { id: 'rold1', key: 'k', label: 'Restart Kehikot to update to 0.13.0', kind: 'restart', refs: [], epic: null, project: null, argv: [], cwd: dir, asker: KEHIKOT, origin: null, state: 'queued', why: null, pri: 1, rank: 1, queuedAt: 1, startedAt: null, finishedAt: null, exit: null, pid: null, overdue: false, hold: TOKEN }
    writeFileSync(join(dir, 'runs.json'), JSON.stringify({ version: 1, runs: [old] }))
    const released: boolean[] = []
    const kept = new Queue({ dir, capacity: () => capacity, busy: () => CALM, sampler: null, release: async (_t, go) => (released.push(go), null), restarted: { reason: 'app-update', version: '0.13.0' } })
    queues.push(kept)
    const run = kept.get('rold1')!
    expect(run.state).toBe('cancelled')
    expect(run.why).toBe('Dropped: Kehikot is already on 0.13.0, the version this restart was for.')
    /* The host that held it is gone: nobody is told to restart, nor not to. */
    expect(released).toEqual([])
  })

  test('a held restart found after this module alone was started again stays held', () => {
    const dir = scratch()
    const old = { id: 'rold2', key: 'k', label: 'Restart Kehikot to update to 0.13.0', kind: 'restart', refs: [], epic: null, project: null, argv: [], cwd: dir, asker: KEHIKOT, origin: null, state: 'queued', why: null, pri: 1, rank: 1, queuedAt: 1, startedAt: null, finishedAt: null, exit: null, pid: null, overdue: false, hold: TOKEN }
    writeFileSync(join(dir, 'runs.json'), JSON.stringify({ version: 1, runs: [old] }))
    const kept = new Queue({ dir, capacity: () => capacity, busy: () => CALM, sampler: null, restarted: { reason: 'module-update', version: '0.20.30' } })
    queues.push(kept)
    expect(kept.get('rold2')!.state).toBe('queued')
  })

  test('a run over its time limit is flagged in its view, queue_status and the Inbox, then stopped with its group and its session told', async () => {
    const { q, ask, step, told, now } = setUp({ timeLimits: { verify: 3 * MIN } })
    const run = q.enqueue(ask('bun test', 'verify', '/tmp/project'))
    expect(run.state).toBe('running')
    await step(2 * MIN)
    expect(q.view(q.get(run.id)!).over).toBeNull()
    await step()
    const view = q.view(q.get(run.id)!)
    expect(view.state).toBe('running')
    expect(view.over).toEqual({ since: run.startedAt! + 3 * MIN, stopAt: run.startedAt! + 3 * MIN + OVER_GRACE_MS, limitMs: 3 * MIN })
    expect(runSaid(view)).toContain('Over its time limit')
    const item = inboxItems([view], now()).find((one) => one.id === `run:${run.id}`)!
    expect(item.label).toStartWith('Over its time limit: bun test')
    expect(item.detail).toContain(overSaid(view.kind, view.over!, now()))
    await step(OVER_GRACE_MS)
    const stopped = q.get(run.id)!
    expect(stopped.state).toBe('cancelled')
    expect(stopped.why).toBe(`Stopped: it ran ${3 + OVER_GRACE_MS / MIN} min, past the 3 min tests may run. Ask for it again if it still needs to run.`)
    expect(told.find((one) => one.id === run.id)?.why).toStartWith('Stopped: it ran')
    for (let i = 0; i < 50 && alive(stopped.pid!); i++) await Bun.sleep(20)
    expect(alive(stopped.pid!)).toBe(false)
  })

  test('every kind a person can ask for has a time limit, longer than any honest run of it', () => {
    for (const kind of ['verify', 'typecheck', 'e2e', 'build', 'task', 'push', 'review', 'other'] as const) expect(TIME_LIMITS_MS[kind]).toBeGreaterThanOrEqual(30 * MIN)
    expect(OVER_GRACE_MS).toBeGreaterThanOrEqual(MIN)
  })
})
