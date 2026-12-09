import { describe, expect, test } from 'bun:test'

import { busySaid, heldBy, pressureOf, warnMost, type Busy } from '../queue/busy.ts'
import { busyReader, CpuIdle, cpuTimes, MemoryPressure, PRESSURE_MS } from '../queue/sample.ts'

/**
 * How busy the machine is, from fixed samples: CPU idle from `os.cpus()` deltas, memory pressure from
 * the kernel's level, and the load said but never decided by. Nothing here reads this computer.
 */

const at = (idle: number | null, pressure: Busy['pressure'] = 'normal', load = 1): Busy => ({ load, idle, pressure })

describe('what holds a new run (heldBy)', () => {
  test('the issue\'s machine: load 21 on 12 cores with the CPU 62% idle holds nothing', () => {
    expect(heldBy(at(62, 'normal', 21), 30, 0, 2)).toBeNull()
  })
  test('a CPU less idle than the limit holds, said as how busy it is', () => {
    expect(heldBy(at(15), 30, 0, 2)).toBe('CPU 85% busy')
    expect(heldBy(at(30), 30, 0, 2)).toBeNull()
    expect(heldBy(at(null), 30, 0, 2)).toBeNull()
  })
  test('critical memory pressure holds first; warn holds only once half of Runs at once run', () => {
    expect(heldBy(at(15, 'critical'), 30, 0, 2)).toBe('memory pressure critical')
    expect(heldBy(at(90, 'warn'), 30, 1, 4)).toBeNull()
    expect(heldBy(at(90, 'warn'), 30, 2, 4)).toBe('memory pressure high, 2 running (at most 2 while it is)')
    expect(warnMost(1)).toBe(1)
    expect(warnMost(5)).toBe(2)
  })
  test('the kernel\'s levels, and anything else read as nothing', () => {
    expect([1, 2, 4, 0, 3, Number.NaN].map(pressureOf)).toEqual(['normal', 'warn', 'critical', null, null, null])
  })
  test('said in a few words', () => {
    expect(busySaid(at(62, 'normal', 14.24))).toBe('CPU 38% busy · load 14.2 · memory pressure normal')
    expect(busySaid({ load: 2, idle: null, pressure: null })).toBe('CPU not read yet · load 2')
  })
})

describe('CPU idle from os.cpus() deltas', () => {
  test('the idle share between two looks at least two seconds apart, never since boot', () => {
    let now = 0
    let times = { idle: 1_000_000, total: 1_100_000 }
    const cpu = new CpuIdle(() => times, () => now)
    expect(cpu.idle()).toBeNull()
    now = 1_000
    times = { idle: 1_000_500, total: 1_101_000 }
    expect(cpu.idle()).toBeNull()
    now = 3_000
    /* Against the newest look at least two seconds old (at 1 s): 100 of 1000 idle. */
    times = { idle: 1_000_600, total: 1_102_000 }
    expect(cpu.idle()).toBe(10)
    now = 17_500
    /* The first looks are older than the window: the one at 3 s is the base, 9000 of 10000 idle. */
    times = { idle: 1_009_600, total: 1_112_000 }
    expect(cpu.idle()).toBe(90)
  })
  test('sums every core', () => {
    const core = (idle: number, user: number) => ({ model: '', speed: 0, times: { user, nice: 0, sys: 0, idle, irq: 0 } })
    expect(cpuTimes([core(10, 5), core(20, 15)])).toEqual({ idle: 30, total: 50 })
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

describe('one reading per moment', () => {
  test('read at most once a second, so every sentence of one moment says the same', () => {
    let now = 0
    let reads = 0
    const cpu = { idle: () => (reads++, 50) } as unknown as CpuIdle
    const memory = { level: () => 'normal' } as unknown as MemoryPressure
    const busy = busyReader(cpu, memory, () => 3, () => now)
    expect(busy()).toEqual({ load: 3, idle: 50, pressure: 'normal' })
    busy()
    expect(reads).toBe(1)
    now = 1_000
    busy()
    expect(reads).toBe(2)
  })
})
