import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runSaid } from '../doors.ts'
import { cpuSeconds, IDLE_MS, idleSaid, idleSince, look, treeOf, type Cpu, type Watch } from '../queue/idle.ts'
import { Queue } from '../queue/queue.ts'
import { alive } from '../queue/runner.ts'

const cpu = (entries: [number, number][]): Cpu => new Map(entries)
const MIN = 60_000

/** The looks of a tree whose CPU grows by `rate` seconds of CPU per second, one look a minute. */
function looks(rates: number[], pids = [10, 11]): Watch {
  let watch: Watch | null = null
  let used = 0
  rates.forEach((rate, step) => {
    used += rate * 60
    watch = look(watch, cpu(pids.map((pid, at) => [pid, at === 0 ? used : 0])), step * MIN)
  })
  return watch!
}

describe('idle slots (issue #48)', () => {
  test('ps cputime, in seconds', () => {
    expect(cpuSeconds('0:00.12')).toBeCloseTo(0.12)
    expect(cpuSeconds('1:02.50')).toBeCloseTo(62.5)
    expect(cpuSeconds('1:02:03')).toBe(3723)
    expect(cpuSeconds('2-00:00:01')).toBe(172_801)
    expect(Number.isNaN(cpuSeconds('x'))).toBe(true)
  })
  test('a run\'s tree is its group and everything below it, nothing else', () => {
    const ps = ['100 1 100 0:00.01', '101 100 100 0:00.50', '102 101 102 0:01.00', '200 1 200 9:00.00', '103 102 102 0:00.10', ' bad line'].join('\n')
    expect([...treeOf(ps, 100).keys()].sort()).toEqual([100, 101, 102, 103])
  })
  test('quiet for the whole time: idle, and since when', () => {
    const watch = looks([0, 0, 0, 0, 0, 0, 0])
    expect(idleSince(watch, 6 * MIN)).toBe(0)
    expect(idleSince(watch, 6 * MIN, 10 * MIN)).toBeNull()
    expect(IDLE_MS).toBeGreaterThanOrEqual(3 * MIN)
  })
  test('not before it has been quiet for long enough', () => {
    expect(idleSince(looks([0, 0, 0]), 2 * MIN)).toBeNull()
  })
  test('working at any look ends it: a busy run is never flagged', () => {
    expect(idleSince(looks([0, 0, 0, 0.9, 0, 0]), 5 * MIN)).toBeNull()
    expect(idleSince(looks([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]), 5 * MIN)).toBeNull()
  })
  test('a polling loop\'s short-lived sleeps are quiet: new processes that used next to nothing', () => {
    let watch: Watch | null = null
    for (let step = 0; step < 8; step++) watch = look(watch, cpu([[10, 0.5], [1000 + step, 0.01]]), step * MIN)
    expect(idleSince(watch, 7 * MIN)).toBe(0)
  })
  test('output is activity: a run that wrote since the last look is working, however little CPU it used', () => {
    let watch: Watch | null = null
    for (let step = 0; step < 8; step++) watch = look(watch, cpu([[10, 0]]), step * MIN, 100 * step)
    expect(watch!.quietSince).toBeNull()
    expect(idleSince(watch, 7 * MIN)).toBeNull()
    /* It stops writing: quiet from then on. */
    for (let step = 8; step < 15; step++) watch = look(watch, cpu([[10, 0]]), step * MIN, 700)
    expect(idleSince(watch, 14 * MIN)).toBe(7 * MIN)
  })
  test('a new process that is busy is activity', () => {
    const was = look(null, cpu([[10, 1]]), 0)
    expect(look(was, cpu([[10, 1], [11, 30]]), MIN).quietSince).toBeNull()
  })
  test('the words say how long, and when the queue stops it if it stays idle', () => {
    const said = idleSaid(0, 2 * MIN)
    expect(said).toContain('Idle in its slot')
    expect(said).toContain('2 min')
    expect(said).toContain('stops it in 3 min')
  })
})

describe('the queue: a run idle in its slot frees it (issue #60)', () => {
  const made: string[] = []
  let q: Queue | null = null
  afterEach(() => {
    q?.stop()
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  test('quiet: said in its view and queue_status; working again: not; idle past the threshold: stopped with its group, said, its session told, and the next run starts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-idle-'))
    made.push(dir)
    let now = 1_000_000
    /* A real run in its own process group (a sleep), so stopping it stops nothing else; its CPU is whatever the test says. */
    let used = 0
    const told: { id: string; why: string | null }[] = []
    q = new Queue({
      dir,
      capacity: () => ({ most: 1, idleAbove: 30, waitMs: 600_000 }),
      busy: () => ({ load: 0, idle: null, pressure: null }),
      clock: () => now,
      idleMs: 3 * MIN,
      sampler: async (roots) => new Map(roots.map((root) => [root, cpu([[root, used]])])),
      ended: (run) => told.push({ id: run.id, why: run.why }),
    })
    const asker = { via: 'mcp' as const, said: 'a test', token: 'tok-long-enough-token-0123456789', conversation: 'c1' }
    const ask = (label: string, argv: string[]) => q!.enqueue({ argv, cwd: tmpdir(), env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, kind: 'verify', label, refs: [], epic: null, project: null, asker })
    const run = ask('waits', ['sh', '-c', 'sleep 60'])
    const next = ask('next', ['sh', '-c', 'exit 0'])
    expect(run.state).toBe('running')
    expect(q.get(next.id)!.state).toBe('queued')
    const step = async () => {
      now += MIN
      q!.tick()
      await Bun.sleep(10)
    }
    await step()
    await step()
    let view = q.view(q.get(run.id)!)
    expect(view.state).toBe('running')
    expect(view.idleSince).not.toBeNull()
    expect(runSaid(view)).toContain('Idle in its slot')
    expect(runSaid(view)).toContain('the queue stops it in')
    /* It works again: the flag goes, and the count starts over. */
    used += 120
    await step()
    expect(q.view(q.get(run.id)!).idleSince).toBeNull()
    expect(q.get(run.id)!.state).toBe('running')
    for (let i = 0; i < 6 && q.get(run.id)!.state === 'running'; i++) await step()
    view = q.view(q.get(run.id)!)
    expect(view.state).toBe('cancelled')
    expect(view.why).toStartWith('Stopped: idle in its slot for 3 min')
    expect(runSaid(view)).toContain('Stopped: idle in its slot')
    expect(told.find((one) => one.id === run.id)?.why).toStartWith('Stopped: idle in its slot')
    /* Its slot went to the run waiting. */
    expect(['running', 'passed']).toContain(q.get(next.id)!.state)
    for (let i = 0; i < 50 && alive(run.pid!); i++) await Bun.sleep(20)
    expect(alive(run.pid!)).toBe(false)
  })

  test('a run that prints a line now and then with next to no CPU (a suite streamed from another machine) is never stopped; a silent sleeping one is', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-idle-'))
    made.push(dir)
    let now = 1_000_000
    q = new Queue({
      dir,
      capacity: () => ({ most: 2, idleAbove: 30, waitMs: 600_000 }),
      busy: () => ({ load: 0, idle: null, pressure: null }),
      clock: () => now,
      idleMs: 3 * MIN,
      /* No CPU at all, for either: only the output tells them apart. */
      sampler: async (roots) => new Map(roots.map((root) => [root, cpu([[root, 0]])])),
    })
    const asker = { via: 'mcp' as const, said: 'a test', token: 'tok-long-enough-token-0123456789', conversation: 'c1' }
    const ask = (label: string, argv: string[]) => q!.enqueue({ argv, cwd: tmpdir(), env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, kind: 'verify', label, refs: [], epic: null, project: null, asker })
    /* One clock minute per look and a real line every 20 ms: a line between every two looks, as a line every 30 s is. */
    const streams = ask('bee', ['sh', '-c', 'while :; do echo "still testing on bee"; sleep 0.02; done'])
    const sleeps = ask('sleeps', ['sh', '-c', 'sleep 60'])
    for (let i = 0; i < 8; i++) {
      now += MIN
      q.tick()
      await Bun.sleep(80)
    }
    expect(q.get(sleeps.id)!.state).toBe('cancelled')
    expect(q.get(sleeps.id)!.why).toStartWith('Stopped: idle in its slot')
    expect(q.get(streams.id)!.state).toBe('running')
    expect(q.view(q.get(streams.id)!).idleSince).toBeNull()
    q.cancel(streams.id, { person: true })
  })
})
