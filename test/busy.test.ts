import { describe, expect, test } from 'bun:test'

import { busySaid, coresBusy, freeCores, heldBy, kept, measure, pressureOf, warnMost, type Busy, type Point } from '../queue/busy.ts'
import { BUSY_FRESH_MS, coreTimes, KEPT_MS, MemoryPressure, PRESSURE_MS, Sampler, STALE_MS } from '../queue/sample.ts'
import { CORES_NEEDED, coresFor, coresNeededSaid } from '../queue/kinds.ts'

/**
 * How busy the machine is, from fixed samples: each core and the whole computer from `os.cpus()` deltas
 * (`measure`, the ONE measure the start decision and the chart share), memory pressure from the kernel's
 * level, and the load said but never decided by. Nothing here reads this computer.
 */

const TWELVE = Array.from({ length: 12 }, () => 40)
const at = (idle: number | null, pressure: Busy['pressure'] = 'normal', load = 1): Busy => ({ load, idle, pressure, cores: TWELVE })

describe('the one measure, from given os.cpus() samples', () => {
  test('each core busy of itself, the whole as every core\'s idle over every core\'s time', () => {
    const before = [
      { idle: 1000, total: 2000 },
      { idle: 5000, total: 6000 },
    ]
    /* Core 1: 100 of 1000 idle, 90% busy. Core 2: 900 of 1000 idle, 10% busy. Whole: 1000 of 2000 idle. */
    const after = [
      { idle: 1100, total: 3000 },
      { idle: 5900, total: 7000 },
    ]
    expect(measure(before, after)).toEqual({ cores: [90, 10], idle: 50 })
  })
  test('a core that did not move counts as idle time it did not have, never as busy', () => {
    expect(measure([{ idle: 0, total: 0 }, { idle: 0, total: 0 }], [{ idle: 0, total: 0 }, { idle: 300, total: 400 }])).toEqual({ cores: [0, 25], idle: 75 })
  })
  test('looks that do not compare measure nothing', () => {
    expect(measure([], [])).toBeNull()
    expect(measure([{ idle: 0, total: 10 }], [{ idle: 0, total: 10 }, { idle: 0, total: 10 }])).toBeNull()
    expect(measure([{ idle: 5, total: 10 }], [{ idle: 4, total: 20 }])).toBeNull()
    expect(measure([{ idle: 5, total: 10 }], [{ idle: 5, total: 10 }])).toBeNull()
  })
  test('os.cpus() read per core, in its order', () => {
    const core = (idle: number, user: number) => ({ model: '', speed: 0, times: { user, nice: 1, sys: 2, idle, irq: 3 } })
    expect(coreTimes([core(10, 5), core(20, 15)])).toEqual([
      { idle: 10, total: 21 },
      { idle: 20, total: 41 },
    ])
  })
})

describe('free cores, and what holds a new run (heldBy)', () => {
  test('cores\' worth idle, less the share kept free; whole cores said', () => {
    /* 12 cores, 62% idle = 7.44; 30% kept = 3.6: 3.8 free (to a tenth). */
    expect(freeCores(at(62), 30)).toBe(3.8)
    expect(freeCores(at(10), 30)).toBe(0)
    expect(freeCores(at(null), 30)).toBeNull()
    expect(freeCores({ idle: 50, cores: [] }, 30)).toBeNull()
    expect(coresBusy(62, 12)).toBe(4.6)
  })
  test('the issue\'s machine: load 21 on 12 cores with the CPU 62% idle holds nothing', () => {
    expect(heldBy(at(62, 'normal', 21), 30, 0, 2, 2)).toBeNull()
  })
  test('too few free cores for the run holds it: "1 core free, needs 2"', () => {
    expect(heldBy(at(45), 30, 0, 2, 2)).toBe('1 core free, needs 2')
    expect(heldBy(at(45), 30, 0, 2, 1)).toBeNull()
    expect(heldBy(at(15), 30, 0, 2, 1)).toBe('0 cores free, needs 1')
    expect(heldBy(at(null), 30, 0, 2, 4)).toBeNull()
  })
  test('critical memory pressure holds first; warn holds only once half of Runs at once run', () => {
    expect(heldBy(at(15, 'critical'), 30, 0, 2)).toBe('memory pressure critical')
    expect(heldBy(at(90, 'warn'), 30, 1, 4)).toBeNull()
    expect(heldBy(at(90, 'warn'), 30, 2, 4)).toBe('memory pressure high, 2 running (at most 2 while it is)')
    expect(warnMost(1)).toBe(1)
    expect(warnMost(5)).toBe(2)
  })
  test('a run\'s weight is its kind; an unknown kind needs one core, none a test suite\'s two', () => {
    expect(CORES_NEEDED).toMatchObject({ verify: 2, build: 2, push: 2, e2e: 2, typecheck: 1, task: 1, review: 1, restart: 0 })
    expect(coresFor('someday')).toBe(1)
    expect(coresFor(undefined)).toBe(2)
    expect(coresNeededSaid()).toBe('tests, build, push and e2e tests need 2 cores; task, review and typecheck 1')
  })
  test('the kernel\'s levels, and anything else read as nothing', () => {
    expect([1, 2, 4, 0, 3, Number.NaN].map(pressureOf)).toEqual(['normal', 'warn', 'critical', null, null, null])
  })
  test('said in a few words', () => {
    expect(busySaid(at(62, 'normal', 14.24))).toBe('4.6 of 12 cores busy (38%) · load 14.2 · memory pressure normal')
    expect(busySaid({ load: 2, idle: null, pressure: null })).toBe('CPU not read yet · load 2')
  })
})

describe('the one sampler', () => {
  const pressure = { level: () => 'normal' as const }
  test('a look measures since the look before, at most once per BUSY_FRESH_MS, and each look is a point handed on', () => {
    let now = 0
    let times = [{ idle: 0, total: 0 }, { idle: 0, total: 0 }]
    let reads = 0
    const sampler = new Sampler(() => (reads++, times), pressure, () => 3, () => now)
    const heard: Point[] = []
    sampler.listen((point) => heard.push(point))
    expect(sampler.now()).toEqual({ load: 3, idle: null, pressure: 'normal' })
    now = 500
    sampler.now()
    expect(reads).toBe(1)
    now = 2_000
    times = [{ idle: 500, total: 1000 }, { idle: 1000, total: 1000 }]
    expect(sampler.now()).toEqual({ load: 3, idle: 75, pressure: 'normal', cores: [50, 0] })
    expect(heard).toEqual([{ load: 3, idle: 75, pressure: 'normal', cores: [50, 0], at: 2_000, span: 2_000 }])
    now = 2_000 + BUSY_FRESH_MS - 1
    sampler.now()
    expect(heard.length).toBe(1)
    expect(sampler.points()).toEqual(heard)
  })
  test('after a quiet while it measures from a new look, not over the time nobody looked', () => {
    let now = 0
    let times = [{ idle: 0, total: 0 }]
    const sampler = new Sampler(() => times, pressure, () => 1, () => now)
    expect([sampler.stale(), sampler.settling()]).toEqual([true, 0])
    sampler.now()
    expect([sampler.stale(), sampler.settling()]).toEqual([false, BUSY_FRESH_MS])
    now = 5_000
    times = [{ idle: 100, total: 1000 }]
    expect(sampler.now().idle).toBe(10)
    expect(sampler.settling()).toBe(0)
    /* An idle hour nobody looked at, then a busy second: the second is what counts. */
    now += STALE_MS + 3_600_000
    times = [{ idle: 900_000, total: 901_000 }]
    expect(sampler.stale()).toBe(true)
    expect(sampler.now().idle).toBeNull()
    expect(sampler.settling()).toBe(BUSY_FRESH_MS)
    now += BUSY_FRESH_MS
    times = [{ idle: 900_000, total: 902_000 }]
    expect(sampler.settling()).toBe(0)
    expect(sampler.now().idle).toBe(0)
    expect(sampler.points().map((one) => one.span)).toEqual([BUSY_FRESH_MS])
  })
  test('points are kept for KEPT_MS, in memory', () => {
    let now = 0
    let t = 0
    const sampler = new Sampler(() => [{ idle: (t += 500), total: t * 2 }], pressure, () => 1, () => now)
    for (now = 0; now <= KEPT_MS + 10_000; now += 5_000) sampler.now()
    const points = sampler.points()
    expect(points[0]!.at).toBeGreaterThanOrEqual(now - 5_000 - KEPT_MS)
    expect(points.at(-1)!.at).toBe(now - 5_000)
  })
  test('the page keeps its points the same way', () => {
    const p = (at: number): Point => ({ at, span: 2000, load: 0, idle: 50, pressure: null, cores: [50] })
    expect(kept([p(0), p(1000)], p(KEPT_MS + 500)).map((one) => one.at)).toEqual([1000, KEPT_MS + 500])
    /* The same point twice (a stream that reopened) is kept once. */
    expect(kept([p(0), p(1000)], p(1000)).map((one) => one.at)).toEqual([0, 1000])
  })
})

describe('memory pressure', () => {
  test('read in the background, never waited for; read again only after PRESSURE_MS', async () => {
    let now = 0
    let reads = 0
    let level: Busy['pressure'] = 'warn'
    const memory = new MemoryPressure(async () => (reads++, level), () => now)
    expect(memory.level()).toBeNull()
    await new Promise((done) => setTimeout(done, 0))
    expect(memory.level()).toBe('warn')
    expect(reads).toBe(1)
    level = 'critical'
    now = PRESSURE_MS
    expect(memory.level()).toBe('warn')
    await new Promise((done) => setTimeout(done, 0))
    expect(memory.level()).toBe('critical')
    expect(reads).toBe(2)
  })
  test('a reader that fails is nothing known, which holds nothing', async () => {
    const memory = new MemoryPressure(async () => Promise.reject(new Error('no sysctl')), () => 0)
    memory.level()
    await new Promise((done) => setTimeout(done, 0))
    expect(memory.level()).toBeNull()
  })
})
