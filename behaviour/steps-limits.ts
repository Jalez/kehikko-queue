import { strict as assert } from 'node:assert'
import { defineSteps } from 'kehikot-module-protocol/testing/gherkin'

import { inboxItems } from '../src/inbox.ts'
import { Controlled } from './controlled.ts'
import { AGENT_TOKEN, type QueueWorld } from './world.ts'

async function setup(w: QueueWorld) {
  const { noticeFor } = await import('../doors.ts')
  w.controlled = new Controlled(w.project, noticeFor)
  return w.controlled
}

function machine(w: QueueWorld) {
  assert(w.controlled)
  return w.controlled
}

const scheduling = defineSteps<QueueWorld>(define => {
  define('a busy computer with one free slot and a minute wait limit', async w => {
    const m = await setup(w)
    m.idle = 0
  })
  define('I queue a check on the busy computer', w => {
    const m = machine(w)
    m.first = m.enqueue('first')
  })
  define('the check waits until the minute is up', w => {
    const m = machine(w)
    m.now += 59_999
    m.queue.tick()
    assert.equal(m.first.state, 'queued')
  })
  define('it starts even though the computer is still busy', w => {
    const m = machine(w)
    m.now++
    m.queue.tick()
    assert.equal(m.first.state, 'running')
    assert(m.first.overdue)
  })
  define('one check running and two waiting', async w => {
    const m = await setup(w)
    m.first = m.enqueue('first')
    assert.equal(m.first.state, 'running')
    m.idle = 75
    assert.equal(m.enqueue('second').state, 'queued')
    assert.equal(m.enqueue('third').state, 'queued')
  })
  define('the next check gets the slot', w => {
    const runs = machine(w).queue.list()
    assert.deepEqual(runs.filter(r => r.state === 'running').map(r => r.label), ['second'])
    assert.equal(runs.find(r => r.label === 'third')?.position, 1)
  })
})

const page = defineSteps<QueueWorld>(define => {
  define('I look at the queue in a short container', w => {
    machine(w).show(false)
  })
  define('I see two waiting and how busy the computer is', w => {
    assert.match(machine(w).page.summary, /2 waiting/)
    assert.match(machine(w).page.summary, /25%/)
  })
  define('growing the container reveals the list, rows and full detail', w => {
    assert.deepEqual(machine(w).page.levels, ['list', 'rows', 'full'])
  })
  define('I open the running check from the Inbox', w => {
    machine(w).show(true)
  })
  define('the quiet item leads to that check', w => {
    const { page, first } = machine(w)
    assert.equal(page.item.priority, 'low')
    assert.equal(page.item.state, 'working')
    assert.equal(page.focused, first.id)
    assert.equal(page.drawer, first.id)
  })
  define('a day later the old items drop out', w => {
    const m = machine(w)
    assert.deepEqual(inboxItems(m.queue.list(), m.now + 86_400_001), [])
  })
})

const lifecycle = defineSteps<QueueWorld>(define => {
  define('the check uses no CPU and writes nothing for a minute', async w => {
    const m = machine(w)
    m.queue.tick()
    await Promise.resolve()
    m.now += 60_000
    m.queue.tick()
    await Promise.resolve()
  })
  define('the check exceeds its two minute limit and grace period', w => {
    const m = machine(w)
    m.now += 150_001
    m.queue.tick()
  })
  define('Queue stops it and tells its session {string}', async (w, reason) => {
    const m = machine(w)
    assert.equal(m.first.state, 'cancelled')
    assert.notEqual(await m.children[0], 0)
    m.now += 1001
    await m.reports.flush()
    assert.equal(m.messages.length, 1)
    assert.equal(m.messages[0]?.token, AGENT_TOKEN)
    assert(m.messages[0]?.body.includes(String(reason)), JSON.stringify(m.messages))
  })
  define('Queue restarts while the first check is still running', w => machine(w).restart())
  define('the two waiting checks keep their order', w => {
    assert.deepEqual(machine(w).queue.list().filter(r => r.state === 'queued').map(r => r.label), ['second', 'third'])
  })
  define('the original check exits with code 7', w => machine(w).release())
  define('Queue reports its failure with code 7', w => {
    const m = machine(w)
    const result = m.queue.get(m.first.id)
    assert.equal(result?.state, 'failed')
    assert.equal(result.exit, 7)
  })
})

export const limits = [...scheduling, ...page, ...lifecycle]
