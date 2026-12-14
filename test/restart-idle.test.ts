import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { mcp, runSaid } from '../doors.ts'
import type { Cpu } from '../queue/idle.ts'
import { Queue, type Ask } from '../queue/queue.ts'
import { alive } from '../queue/runner.ts'
import { decide, restartWaitsOn, waitingSaid } from '../queue/schedule.ts'
import type { Busy } from '../queue/busy.ts'

const CALM: Busy = { load: 0, idle: null, pressure: null }

/*
 * Issue #60: an app restart waiting behind a run that is idle in its slot. Its line, and the line of
 * every run behind it, names the run it waits on; and since a run idle past the queue's one idle
 * threshold frees its slot (whatever waits), the restart never waits on a sleeping run: it goes.
 */
const MIN = 60_000
const capacity = { most: 2, idleAbove: 30, waitMs: 10 * MIN }
const at = (id: string, kind: string, rank: number) => ({ id, kind, pri: 1, rank, queuedAt: rank })

describe('the schedule: what an app restart waits on', () => {
  const quiet = { kind: 'task', id: 'r1', label: 'bun run db:migrate', quietSince: 0, idleAt: 5 * MIN }
  const busy = { kind: 'verify', id: 'r2', label: 'bun test', quietSince: null, idleAt: null }
  const waiting = [at('r', 'restart', 2), at('b', 'verify', 3)]

  test('it names the run it waits on, how long it has been quiet, and when the queue stops it if it stays so', () => {
    expect(decide(waiting, [quiet], CALM, 2 * MIN, capacity)).toEqual({ start: null, why: 'The app restart waits for "bun run db:migrate" (r1), quiet for 2 min (stopped in 3 minutes if it stays idle) to finish.' })
    expect(waitingSaid('r', waiting, [quiet], CALM, 2 * MIN, capacity)).toBe('Next: restarts Kehikot when "bun run db:migrate" (r1), quiet for 2 min (stopped in 3 minutes if it stays idle) finishes, or in 19 minutes anyway; what is running then carries on.')
  })

  test('nothing in line waits behind a waiting restart without being told the run everything is behind', () => {
    for (const running of [[quiet], [busy], [quiet, busy]]) {
      const said = waitingSaid('b', waiting, running, CALM, 2 * MIN, capacity)
      expect(said).toContain('waits behind the app restart')
      for (const one of running) expect(said).toContain(`"${one.label}" (${one.id})`)
    }
    /* A restart behind runs still waiting: those are said too. */
    const later = [at('a', 'verify', 1), at('r', 'restart', 2), at('b', 'verify', 3)]
    expect(waitingSaid('b', later, [busy], CALM, 0, capacity)).toContain('"bun test" (r2) and the run waiting ahead of it')
  })

  test('a working run holds it, named', () => {
    expect(decide(waiting, [busy], CALM, 6 * MIN, capacity)).toMatchObject({ start: null, why: 'The app restart waits for "bun test" (r2) to finish.' })
    expect(waitingSaid('r', waiting, [busy], CALM, 6 * MIN, capacity)).toBe('Next: restarts Kehikot when "bun test" (r2) finishes, or in 15 minutes anyway; what is running then carries on.')
  })

  test('many running are counted past the first few, and the waiting ahead of it are said', () => {
    const many = [1, 2, 3, 4, 5].map((n) => ({ kind: 'verify', id: `r${n}`, label: `t${n}` }))
    expect(restartWaitsOn(many, 1, 0)).toBe('"t1" (r1); "t2" (r2); "t3" (r3); 2 more running and the run waiting ahead of it')
  })

  test('once the restart has gone nothing starts for it to cut off', () => {
    expect(decide([at('b', 'verify', 3)], [{ kind: 'restart' }], CALM, 0, capacity)).toEqual({ start: null, why: 'Kehikot is restarting.' })
  })
})

describe('the queue: an app restart behind a run idle in its slot', () => {
  const made: string[] = []
  const queues: Queue[] = []
  afterEach(() => {
    for (const q of queues.splice(0)) q.stop()
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /** A queue on a clock the test moves, whose look at each run's CPU is what `used` says for its label. */
  function setUp(used: Record<string, () => number>) {
    const dir = mkdtempSync(join(tmpdir(), 'queue-restart-idle-'))
    made.push(dir)
    let now = 1_000_000
    const told: { id: string; why: string | null }[] = []
    const released: boolean[] = []
    const labels = new Map<number, string>()
    const q: Queue = new Queue({
      dir,
      capacity: () => capacity,
      busy: () => ({ load: 0, idle: null, pressure: null }),
      clock: () => now,
      idleMs: 3 * MIN,
      sampler: async (roots) => new Map(roots.map((root): [number, Cpu] => [root, new Map([[root, used[labels.get(root) ?? '']?.() ?? 0]])])),
      ended: (run) => told.push({ id: run.id, why: run.why }),
      release: async (_token, go) => (released.push(go), null),
    })
    queues.push(q)
    const start = (label: string) => {
      const ask: Ask = { argv: ['sh', '-c', 'sleep 30'], cwd: tmpdir(), env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, kind: 'task', label, refs: [], epic: null, project: null, asker: { via: 'mcp', said: 'an agent session', token: 'tok-long-enough-token-0123456789', conversation: 'c1' } }
      const run = q.enqueue(ask)
      labels.set(run.pid!, label)
      return run
    }
    const step = async () => {
      now += MIN
      q.tick()
      await Bun.sleep(10)
    }
    return { q, start, step, told, released }
  }

  test('its line names the idle run; past the threshold that run frees its slot, says so, its session is told, and the restart goes', async () => {
    const { q, start, step, told, released } = setUp({})
    const idle = start('bun run db:migrate')
    expect(idle.state).toBe('running')
    q.hold('abcdefghij0123456789', 'Restart Kehikot to update', { via: 'mcp', said: 'Kehikot itself', token: null, conversation: null })
    const restart = () => q.list().find((one) => one.kind === 'restart')!
    expect(restart().waiting).toContain(`"bun run db:migrate" (${idle.id})`)
    await step()
    await step()
    expect(restart().state).toBe('queued')
    expect(restart().waiting).toContain('quiet for')
    expect(restart().waiting).toContain('if it stays idle')
    for (let i = 0; i < 6 && restart().state === 'queued'; i++) await step()
    for (let i = 0; i < 20 && !released.length; i++) await Bun.sleep(10)
    expect(released).toEqual([true])
    const cut = q.get(idle.id)!
    expect(cut.state).toBe('cancelled')
    expect(cut.why).toStartWith('Stopped: idle in its slot for 3 min')
    expect(runSaid(q.view(cut))).toContain('Stopped: idle in its slot')
    expect(told.find((one) => one.id === idle.id)?.why).toStartWith('Stopped: idle in its slot')
    /* Its process group was stopped. */
    for (let i = 0; i < 50 && alive(cut.pid!); i++) await Bun.sleep(20)
    expect(alive(cut.pid!)).toBe(false)
  })

  test('queue_status says first what everything after the restart waits for, by name', async () => {
    const { q, start } = setUp({})
    const holding = start('bun run db:migrate')
    q.hold('abcdefghij0123456789', 'Restart Kehikot to update', { via: 'mcp', said: 'Kehikot itself', token: null, conversation: null })
    const reply = await mcp({ id: 1, method: 'tools/call', params: { name: 'queue_status', arguments: {} } }, new URLSearchParams(), q)
    const text = (reply.body as { result: { content: { text: string }[] } }).result.content[0]!.text
    const held = text.split('\n\n')[1]!
    expect(held).toStartWith('Everything after the app restart waits for it.')
    expect(held).toContain(`"bun run db:migrate" (${holding.id})`)
    q.cancel(holding.id, { person: true })
  })

  test('a working run keeps holding it, and is never stopped', async () => {
    let cpu = 0
    const { q, start, step, released } = setUp({ 'bun test': () => (cpu += 30) })
    const working = start('bun test')
    q.hold('abcdefghij0123456789', 'Restart Kehikot to update', { via: 'mcp', said: 'Kehikot itself', token: null, conversation: null })
    for (let i = 0; i < 8; i++) await step()
    const restart = q.list().find((one) => one.kind === 'restart')!
    expect(restart.state).toBe('queued')
    expect(restart.waiting).toBe(`Next: restarts Kehikot when "bun test" (${working.id}) finishes, or in 12 minutes anyway; what is running then carries on.`)
    expect(q.get(working.id)?.state).toBe('running')
    expect(released).toEqual([])
    q.cancel(working.id, { person: true })
  })
})
