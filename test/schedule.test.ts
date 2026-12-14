import { describe, expect, test } from 'bun:test'

import { decide, defaultCapacity, moved, ordered, priorityOf, waitingSaid, type Capacity, type Waiting } from '../queue/schedule.ts'
import { capacityOf } from '../queue/settings.ts'
import type { Busy } from '../queue/busy.ts'

const MIN = 60_000
const cap: Capacity = { most: 2, idleAbove: 30, waitMs: 10 * MIN }
/** Fixed samples of the machine: how busy it is is handed in, never read here. */
/** Twelve cores; `idle` is the whole computer's idle percent. */
const TWELVE = Array.from({ length: 12 }, () => 50)
const calm: Busy = { load: 1, idle: 80, pressure: 'normal', cores: TWELVE }
const busyAt = (idle: number | null, pressure: Busy['pressure'] = 'normal', load = 14): Busy => ({ load, idle, pressure, cores: TWELVE })
const wk = (id: string, kind: string, queuedAt: number): Waiting => ({ ...w(id, kind, queuedAt), kind })
const w = (id: string, kind: string, queuedAt: number): Waiting => ({ id, pri: priorityOf(kind), rank: queuedAt, queuedAt })

describe('capacity', () => {
  test('nothing starts while the most at once are running', () => {
    expect(decide([w('a', 'push', 0)], 2, calm, 0, cap)).toEqual({ start: null, why: expect.stringContaining('2 running') })
    expect(decide([w('a', 'push', 0)], 1, calm, 0, cap)).toEqual({ start: 'a', overdue: false })
  })
  test('the defaults follow the cores: one per six; 15% of the computer kept free', () => {
    expect(defaultCapacity(12)).toEqual({ most: 2, idleAbove: 15, waitMs: 10 * MIN })
    expect(defaultCapacity(4)).toEqual({ most: 1, idleAbove: 15, waitMs: 10 * MIN })
    expect(defaultCapacity(24).most).toBe(4)
  })
  test('the settings override, 0 is automatic; the old load limit means nothing', () => {
    expect(capacityOf({}, 12)).toMatchObject(defaultCapacity(12))
    expect(capacityOf({ most: 3, idle_above: 20, wait: 2 }, 12)).toMatchObject({ most: 3, idleAbove: 20, waitMs: 2 * MIN })
    expect(capacityOf({ idle_above: 0, load_above: 6, load: 0.5 }, 12).idleAbove).toBe(15)
    expect(capacityOf({ most: 0 }, 12).most).toBe(2)
  })
})

describe('the busy guard (CPU idle, memory pressure) and its bound', () => {
  test('a high load with an idle CPU holds nothing: the load decides nothing (macOS counts disk waits in it)', () => {
    expect(decide([w('a', 'push', 0)], 0, busyAt(62, 'normal', 21), 0, cap)).toEqual({ start: 'a', overdue: false })
  })
  test('a run starts only while its own cores are free on top of what is kept free, said as cores', () => {
    /* 12 cores, 30% kept (3.6): 15% idle is 1.8 cores, none of them free. */
    expect(decide([w('a', 'push', 0)], 0, busyAt(15), 5 * MIN, cap)).toEqual({ start: null, why: 'Held: 0 cores free, needs 2.' })
    /* 45% idle is 5.4 cores, 1.8 free: a two-core run waits, a one-core typecheck starts. */
    expect(decide([wk('a', 'verify', 0)], 0, busyAt(45), 0, cap)).toEqual({ start: null, why: 'Held: 1 core free, needs 2.' })
    expect(decide([wk('a', 'typecheck', 0)], 0, busyAt(45), 0, cap).start).toBe('a')
  })
  test('the first in line decides: a small run never jumps a big one held for cores', () => {
    expect(decide([wk('big', 'e2e', 0), wk('small', 'typecheck', 1)], 0, busyAt(45), 0, cap)).toEqual({ start: null, why: 'Held: 1 core free, needs 2.' })
  })
  test('exactly the cores it needs is enough; a CPU not read yet holds nothing', () => {
    /* 25% kept is 3 cores; 41.7% idle is 5 cores: 2 free. */
    expect(decide([wk('a', 'verify', 0)], 0, busyAt(41.7), 0, { ...cap, idleAbove: 25 }).start).toBe('a')
    expect(decide([w('a', 'push', 0)], 0, busyAt(null), 0, cap).start).toBe('a')
    expect(decide([w('a', 'push', 0)], 0, { load: 1, idle: 10, pressure: null }, 0, cap).start).toBe('a')
  })
  test('critical memory pressure holds every new run, however idle the CPU', () => {
    expect(decide([w('a', 'push', 0)], 0, busyAt(90, 'critical'), 0, cap)).toEqual({ start: null, why: 'Held: memory pressure critical.' })
  })
  test('memory pressure warn slows down: at most half of Runs at once', () => {
    const four = { ...cap, most: 4 }
    expect(decide([w('a', 'push', 0)], 1, busyAt(90, 'warn'), 0, four).start).toBe('a')
    expect(decide([w('a', 'push', 0)], 2, busyAt(90, 'warn'), 0, four)).toEqual({ start: null, why: 'Held: memory pressure high, 2 running (at most 2 while it is).' })
    /* One at once is still one: warn never holds the first. */
    expect(decide([w('a', 'push', 0)], 0, busyAt(90, 'warn'), 0, { ...cap, most: 1 }).start).toBe('a')
  })
  test('but never forever: after waitMs the oldest starts if a slot is free', () => {
    const queue = [w('young', 'push', 9 * MIN), w('old', 'verify', 0)]
    expect(decide(queue, 0, busyAt(5), 10 * MIN, cap)).toEqual({ start: 'old', overdue: true })
    expect(decide(queue, 0, busyAt(90, 'critical'), 10 * MIN, cap)).toEqual({ start: 'old', overdue: true })
    expect(decide(queue, 2, busyAt(5), 10 * MIN, cap).start).toBeNull()
  })
  test('a waiting run says what it waits for', () => {
    const queue = [w('a', 'push', 0), w('b', 'verify', 1)]
    expect(waitingSaid('a', queue, 2, calm, 0, cap)).toContain('Next: waiting for one of the 2 running')
    expect(waitingSaid('b', queue, 0, busyAt(15), 4 * MIN, cap)).toBe('2nd in the queue: held: 0 cores free, needs 2; starts when it eases, or in 7 minutes anyway.')
    expect(waitingSaid('b', queue, 0, busyAt(80, 'critical'), 4 * MIN, cap)).toBe('2nd in the queue: held: memory pressure critical; starts when it eases, or in 7 minutes anyway.')
    expect(waitingSaid('b', queue, 0, calm, 4 * MIN, cap)).toBe('2nd in the queue.')
  })
})

describe('priority and order', () => {
  test('a push goes before a background run asked earlier; first come first served within a priority', () => {
    const queue = [w('v1', 'verify', 1), w('r1', 'review', 2), w('p1', 'push', 3), w('p2', 'push', 4), w('v2', 'other', 5)]
    expect(ordered(queue).map((one) => one.id)).toEqual(['p1', 'p2', 'v1', 'r1', 'v2'])
    expect(decide(queue, 0, calm, 10, cap).start).toBe('p1')
  })
  test('the person moves a run up, down and to the top, across priorities too', () => {
    const queue = [w('p1', 'push', 1), w('v1', 'verify', 2), w('v2', 'verify', 3), w('v3', 'verify', 4)]
    const apply = (id: string, to: 'up' | 'down' | 'top') => {
      const next = moved(queue, id, to)!
      const one = queue.find((x) => x.id === id)!
      one.pri = next.pri
      one.rank = next.rank
      return ordered(queue).map((x) => x.id)
    }
    expect(apply('v3', 'up')).toEqual(['p1', 'v1', 'v3', 'v2'])
    expect(apply('v3', 'top')).toEqual(['v3', 'p1', 'v1', 'v2'])
    expect(apply('p1', 'down')).toEqual(['v3', 'v1', 'p1', 'v2'])
    expect(moved(queue, 'v3', 'top')).toBeNull()
    expect(moved(queue, 'v2', 'down')).toBeNull()
  })
})
