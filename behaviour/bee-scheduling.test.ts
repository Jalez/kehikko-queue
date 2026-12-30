import { expect, test } from 'bun:test'
import { decide, moved } from '../queue/schedule.ts'

const capacity = { most: 2, perKind: { e2e: 1 }, idleAbove: 10, waitMs: 50, restartWaitMs: 100 }
const free = { idle: 100, load: 0, pressure: null }
const local = { id: 'local', kind: 'e2e', pri: 1, rank: 2, queuedAt: 0 }
const bee = { ...local, id: 'bee', bee: 'kehikko-browser', rank: 1 }
const occupied = { ...bee, id: 'running' }
const restart = { ...local, kind: 'restart', id: 'restart', rank: 3 }

test('sampling gates only local starts, and moving local to top wins once sampled', () => {
  const first = { ...local, ...moved([bee, local], local.id, 'top') }
  expect(decide([bee, first], [], free, 1, capacity, true).start).toBe('bee')
  expect(decide([bee, first], [], free, 1, capacity).start).toBe('local')
  expect(decide([bee, local], [], free, 1, capacity).start).toBe('bee')
  expect(decide([bee, local], [occupied], free, 1, capacity, true).start).toBeNull()
})

test('occupied Bee consumes no local kind or capacity, overdue work still respects kind limits', () => {
  const busy = { ...free, idle: 0, cores: [100, 100, 100, 100] }
  expect(decide([bee, local], [occupied], busy, 50, capacity)).toEqual({ start: 'local', overdue: true })
  expect(decide([bee, local], [occupied, { kind: 'e2e' }], free, 51, capacity).start).toBeNull()
  expect(decide([bee, local], [{ kind: 'e2e' }], busy, 1, capacity).start).toBe('bee')
})

test('restart fences both machines through sampling and expires even behind blocked Bee', () => {
  const after = { ...bee, rank: 4 }
  expect(decide([local, restart, after], [], free, 1, capacity, true).start).toBeNull()
  expect(decide([bee, local], [restart], free, 1, capacity).start).toBeNull()
  expect(decide([bee, restart], [occupied], free, 99, capacity).start).toBeNull()
  expect(decide([bee, restart], [occupied], free, 100, capacity, true)).toEqual({ start: 'restart', overdue: true })
})
