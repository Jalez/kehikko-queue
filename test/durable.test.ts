import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { mayStart, slotsRule, takeSlot, type Entry } from '../bin/local-slots.ts'
import { capacityOf } from '../queue/settings.ts'
import { Queue, type Ask, type Run } from '../queue/queue.ts'
import { READ_WINDOW_MS, Reports, type Told } from '../queue/reports.ts'

/*
 * Kehikot or Queue away (Jalez/kehikko#765): a waiting run is never dropped without the session that asked
 * being told, a report waiting to be told survives Queue restarting, and while Queue is away the CLI still
 * starts heavy work a few at a time, in order, by a lock and not by a clock.
 */

const made: string[] = []
const queues: Queue[] = []
afterEach(() => {
  for (const q of queues.splice(0)) q.stop()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const scratch = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `queue-${name}-`))
  made.push(dir)
  return dir
}

const ask = (over: Partial<Ask> = {}): Ask => ({
  argv: ['sh', '-c', 'exit 0'],
  cwd: tmpdir(),
  env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  kind: 'verify',
  label: 'suite',
  refs: [],
  epic: null,
  project: null,
  asker: { via: 'cli', said: 'a shell', token: 'P'.repeat(32), conversation: null },
  ...over,
})

/** A pid that is certainly gone: a process that ran and exited. */
async function deadPid(): Promise<number> {
  const child = Bun.spawn(['true'])
  await child.exited
  return child.pid
}

describe('a waiting run dropped for good is told', () => {
  test('its command stopped waiting (Kehikot away longer than the CLI waits): cancelled, and the asking session told', async () => {
    const told: Array<{ run: Run; watched: boolean }> = []
    const q = new Queue({
      dir: scratch('holder'),
      capacity: () => ({ most: 2, idleAbove: 30, waitMs: 10 * 60_000 }),
      /* Swamped: the run waits. */
      busy: () => ({ load: 99, idle: 0, pressure: 'critical' }),
      ended: (run, watched) => told.push({ run, watched }),
    })
    queues.push(q)
    const holder = await deadPid()
    const run = q.enqueue(ask({ asker: { via: 'cli', said: 'a shell', token: 'P'.repeat(32), conversation: null, holder } }))
    /* The queue's next look (`enqueue` takes one at once) finds its command gone. */
    q.tick()
    expect(q.get(run.id)!.state).toBe('cancelled')
    expect(told.map((one) => [one.run.id, one.run.why, one.watched])).toEqual([[run.id, 'The command that asked for it stopped waiting before it started.', false]])
  })
})

describe('a report waiting to be told survives Queue restarting', () => {
  test('kept in its file; a new Reports on the same file tells it when it is due', async () => {
    const file = join(scratch('reports'), 'reports.json')
    let now = 1_000_000
    const timers: Array<{ at: number; then: () => void }> = []
    const sent: string[] = []
    const make = (answer: Told) =>
      new Reports(
        {
          file,
          clock: () => now,
          send: async (_token, body) => (sent.push(body), answer),
          later: (then, ms) => {
            timers.push({ at: now + ms, then })
            return { cancel: () => {} }
          },
        },
        (run) => `Run "${run.label}" ${run.state}`,
      )
    const first = make('refused')
    const run = { ...new Queue({ dir: scratch('q'), capacity: () => ({ most: 1, idleAbove: 30, waitMs: 1 }), busy: () => ({ load: 0, idle: null, pressure: null }) }).enqueue(ask()), state: 'cancelled' as const, finishedAt: now, why: 'The command that asked for it stopped waiting before it started.' }
    first.ended(run, false)
    expect(existsSync(file)).toBe(true)
    /* Queue stops before it is due; a new one starts on the same folder. */
    timers.length = 0
    now += READ_WINDOW_MS
    const second = make('told')
    expect(second.held()).toEqual([run.id])
    for (const timer of timers.splice(0)) if (timer.at <= now) timer.then()
    await Bun.sleep(0)
    expect(sent).toEqual([`Run "suite" cancelled`])
    expect(second.held()).toEqual([])
    expect(make('told').held()).toEqual([])
  })
})

describe('the CLI’s local slots while Queue is away', () => {
  const entry = (name: string): Entry => ({ name, held: name.startsWith('h'), pid: 1, cores: Number(name.split('-')[3]) })

  test('the rule is Queue’s own: Runs at once, and the cores less the share kept free', () => {
    const dir = scratch('rule')
    expect(slotsRule(dir, 12)).toEqual({ most: capacityOf({}, 12).most, cores: 10 })
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ most: 3, idle_above: 50 }))
    expect(slotsRule(dir, 12)).toEqual({ most: capacityOf({ most: 3, idle_above: 50 }, 12).most, cores: 6 })
  })

  test('the first ticket in line starts when fewer than most hold a slot and its cores fit; never one behind it first', () => {
    const rule = { most: 2, cores: 4 }
    const tickets = ['t-000000000000001-11-2', 't-000000000000002-12-1']
    expect(mayStart(tickets.map(entry), tickets[0]!, 2, rule)).toBe(true)
    expect(mayStart(tickets.map(entry), tickets[1]!, 1, rule)).toBe(false)
    expect(mayStart([entry('h-000000000000000-10-2'), entry('h-000000000000000-13-2'), ...tickets.map(entry)], tickets[0]!, 2, rule)).toBe(false)
    expect(mayStart([entry('h-000000000000000-10-3'), ...tickets.map(entry)], tickets[0]!, 2, rule)).toBe(false)
    /* More than the whole budget: alone. */
    expect(mayStart([entry('t-000000000000001-11-8')], 't-000000000000001-11-8', 8, rule)).toBe(true)
  })

  test('at most `most` at once, the rest in the order they asked, each woken by the folder changing, not a clock', async () => {
    const folder = join(scratch('slots'), 'local-slots')
    const rule = { most: 1, cores: 8 }
    const started: string[] = []
    let clock = 1000
    const take = (name: string, pid: number) => takeSlot(folder, 2, rule, { pid, alive: () => true, now: () => clock++ }).then((slot) => (started.push(name), slot))
    const a = take('a', 101)
    const b = take('b', 102)
    const c = take('c', 103)
    const first = await a
    await Bun.sleep(50)
    expect(started).toEqual(['a'])
    first.release()
    const second = await b
    await Bun.sleep(50)
    expect(started).toEqual(['a', 'b'])
    second.release()
    ;(await c).release()
    expect(started).toEqual(['a', 'b', 'c'])
    expect(readdirSync(folder)).toEqual([])
  })

  test('a slot whose command is gone is cleared by the next look', async () => {
    const folder = join(scratch('dead'), 'local-slots')
    const dead = await deadPid()
    const { mkdirSync } = await import('node:fs')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `h-000000000000001-${dead}-2`), '')
    const slot = await takeSlot(folder, 2, { most: 1, cores: 8 })
    expect(readdirSync(folder).filter((name) => name.includes(`-${dead}-`))).toEqual([])
    slot.release()
  })
})
