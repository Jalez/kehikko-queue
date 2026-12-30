import { expect, test } from 'bun:test'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Queue } from '../queue/queue.ts'
import { tmpdir } from 'node:os'

test('lost work supersedes a matching pass and stays distinct from a real cancellation', () => {
  using resultsDir = mkdtempDisposableSync(join(tmpdir(), 'queue-results-'))
  const dir = resultsDir.path
  const check = { project: dir, label: 'browser', refs: ['gh#42'], kind: 'verify', epic: null }
  const now = Date.now()
  writeFileSync(join(dir, 'runs.json'), JSON.stringify({ runs: [
    { ...check, id: 'lost', queuedAt: now - 2, finishedAt: now, state: 'lost', exit: null },
    { ...check, id: 'pass', queuedAt: now - 4, finishedAt: now - 3, state: 'passed', exit: 0 },
    { ...check, id: 'waiting', label: 'other', queuedAt: now, state: 'queued', exit: null },
  ] }))
  const queue = new Queue({
    dir, restoreEnv: () => ({}),
    capacity: () => ({ most: 1, idleAbove: 20, waitMs: 60000 }),
    busy: () => ({ load: 0, idle: 100, pressure: null, cores: [0] }),
  })
  expect(queue.cancel('waiting', { person: true })).toBeNull()
  const results = queue.resultsFor(dir)
  const matching = results.filter(run => run.label === check.label && run.refs.includes('gh#42'))
  expect(matching.map(run => run.id)).toEqual(['pass', 'lost'])
  expect(matching.at(-1)).toMatchObject({ state: 'cancelled', exit: null, outcomeUnknown: true })
  expect(matching[0]).not.toHaveProperty('outcomeUnknown')
  const cancelled = results.find(run => run.id === 'waiting')
  expect(cancelled).toMatchObject({ state: 'cancelled', exit: null })
  expect(cancelled).not.toHaveProperty('outcomeUnknown')
  queue.stop()
})
