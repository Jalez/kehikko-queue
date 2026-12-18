import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { defineSteps } from 'kehikot-module-protocol/testing/gherkin'
import { readRuns } from 'kehikot-module-protocol/serve'

import type { QueueWorld } from './world.ts'

function check(ok: boolean, why: string): void {
  if (!ok) throw new Error(why)
}

const has = (text: string, part: string, where: string) => check(text.includes(part), `${where} does not say ${JSON.stringify(part)}:\n${text}`)

/** The lines of one part of `queue_status` ("Running (1):" up to the next blank line). */
function part(text: string, title: string): string {
  const at = text.indexOf(`${title} (`)
  if (at < 0) return ''
  const end = text.indexOf('\n\n', at)
  return text.slice(at, end < 0 ? undefined : end)
}

/* Where. */
const where = defineSteps<QueueWorld>((define) => {

  define('a Kehikot project', async (w) => {
    await w.open()
  })

  /* "Start anyway after" at 0 minutes: a run is not held by how busy the computer running the scenarios is. */
  define('Queue starts a run as soon as it has a slot', async (w) => {
    await w.setting('wait', 0)
  })

  define('I set Runs at once to {int}', async (w, most) => {
    await w.setting('most', most)
  })

  define('Queue is not running', async (w) => {
    await w.away()
  })

  define(`the project's package.json has the scripts {string} as {string} and {string} as {string}`, (w, one, line, two, other) => {
    w.write('package.json', `${JSON.stringify({ name: 'demo', private: true, scripts: { [one as string]: line, [two as string]: other } }, null, 2)}\n`)
  })

  define(`the module's environment has {string} as {string} and {string} as {string}`, (w, one, value, two, other) => {
    w.setEnv(one as string, value as string)
    w.setEnv(two as string, other as string)
  })
})

/* An agent. */
const agent = defineSteps<QueueWorld>((define) => {

  define('an agent queues {string} labelled {string}', async (w, line, label) => {
    await w.queue(line as string, label as string)
  })

  define('an agent queued {string} labelled {string}', async (w, line, label) => {
    const said = await w.queue(line as string, label as string)
    check(!said.refused, said.text)
  })

  define('an agent queues {string} labelled {string} as a push', async (w, line, label) => {
    const said = await w.queue(line as string, label as string, { kind: 'push' })
    check(!said.refused, said.text)
  })

  define('an agent queues {string} labelled {string}, expected to fail', async (w, line, label) => {
    await w.queue(line as string, label as string, { expect: 'fail' })
  })

  define('an agent queues {string} labelled {string}, with the preflight {string}', async (w, line, label, preflight) => {
    await w.queue(line as string, label as string, { preflight: ['sh', '-c', preflight] })
  })

  define('an agent queues {string} labelled {string} in the folder {string} of the project', async (w, line, label, folder) => {
    w.write(join(folder as string, '.keep'), '')
    await w.queue(line as string, label as string, { cwd: join(w.project, folder as string) })
  })

  define(`an agent's run {string} is running and holds the slot`, async (w, label) => {
    await w.holding(label as string)
  })

  define(`an agent's run {string} has passed`, async (w, label) => {
    await w.queue('echo all good', label as string)
    const said = await w.wait(label as string)
    has(said.text, '— passed, exit 0', 'queue_wait')
  })

  define(`an agent's run {string} of {string} has passed`, async (w, label, line) => {
    await w.queue(line as string, label as string)
    const said = await w.wait(label as string)
    has(said.text, '— passed, exit 0', 'queue_wait')
  })

  define(`the agent is answered with the run's id, its key and the line that waits for it`, (w) => {
    check(!w.said.refused, w.said.text)
    check(/^Queued r\S+ \(key \S+\)/.test(w.said.text), `queue_run did not answer an id and a key:\n${w.said.text}`)
    has(w.said.text, `wait ${w.id('greet')}`, 'queue_run')
  })

})

/* What an agent does with a run it asked for, or another's. */
const acts = defineSteps<QueueWorld>((define) => {
  define('the agent waits for {string}', async (w, label) => {
    await w.wait(label as string)
  })

  define('{string} finishes', (w, label) => {
    w.finish(label as string)
  })

  define('an agent reads the queue', async (w) => {
    await w.status()
  })

  define('an agent reads {string} by its id', async (w, label) => {
    await w.status(label as string)
  })

  define('the agent cancels {string} with its key', async (w, label) => {
    await w.tool('queue_cancel', { id: w.id(label as string), key: w.key(label as string) })
  })

  define('another agent cancels {string} without a reason', async (w, label) => {
    await w.tool('queue_cancel', { id: w.id(label as string) })
  })

  define('another agent cancels {string} because {string}', async (w, label, reason) => {
    const said = await w.tool('queue_cancel', { id: w.id(label as string), reason })
    check(!said.refused, said.text)
  })

})

/* What an agent reads. */
const reads = defineSteps<QueueWorld>((define) => {
  define('the agent reads that {string} {word} with exit {int}', (w, label, state, exit) => {
    check(!w.said.refused, w.said.text)
    has(w.said.text, `${JSON.stringify(label)} (`, 'the answer')
    has(w.said.text, `— ${state}, exit ${exit}`, 'the answer')
  })

  define('the agent reads {string} in its output', (w, words) => {
    has(w.said.text, words as string, 'the answer')
  })

  define('the agent reads the folder {string} of the project in its output', (w, folder) => {
    has(w.said.text, join(w.project, folder as string), 'the answer')
  })

  define('the agent reads {string} under {string}', (w, label, title) => {
    has(part(w.said.text, title as string), JSON.stringify(label), `queue_status's ${title}`)
  })

  define('the agent is told {string}', (w, words) => {
    has(w.said.text, words as string, 'the answer')
  })

  define('the agent is refused', (w) => {
    check(w.said.refused, `it was not refused:\n${w.said.text}`)
  })

  define('no run {string} is in the queue', async (w, label) => {
    const said = await w.status()
    check(!said.text.includes(JSON.stringify(label)), `${label} is in the queue:\n${said.text}`)
  })

  define('queue_status lists {string} as {word} with exit {int}', async (w, label, state, exit) => {
    const said = await w.status(label as string)
    has(said.text, `— ${state}, exit ${exit}`, `queue_status of ${label}`)
  })

  define('queue_status lists {string} as {word}', async (w, label, state) => {
    await w.until(label as string, state as string)
  })

  define('queue_status says of {string} {string}', async (w, label, words) => {
    const said = await w.status(label as string)
    has(said.text, words as string, `queue_status of ${label}`)
  })

  define('{string} is number {int} in line', async (w, label, place) => {
    const said = await w.status(label as string)
    has(said.text, `#${place} in line`, `queue_status of ${label}`)
  })
})

/* A shell. */
const shell = defineSteps<QueueWorld>((define) => {

  define('a shell runs {string} through kehikot-queue, labelled {string}', async (w, line, label) => {
    await w.cli(['run', '--kind', 'task', '--label', label as string, '--', 'sh', '-c', line as string])
  })

  define('a shell queues {string} through kehikot-queue without waiting, labelled {string}', async (w, line, label) => {
    await w.cli(['run', '--detach', '--kind', 'task', '--label', label as string, '--', 'sh', '-c', line as string])
  })

  define('a shell waits for {string} through kehikot-queue', async (w, label) => {
    await w.cli(['wait', w.id(label as string)])
  })

  define('a shell runs {string} under the guard', async (w, line) => {
    await w.cli(['run', '--guard', '--', 'sh', '-c', line as string])
  })

  define('the shell prints {string}', (w, words) => {
    has(w.shell.out, words as string, `the shell's output (it said on stderr: ${w.shell.err.trim()})`)
  })

  define('the shell is told {string}', (w, words) => {
    has(w.shell.err, words as string, `what kehikot-queue said`)
  })

  define('the shell exits with {int}', (w, code) => {
    check(w.shell.code === code, `the shell exited with ${w.shell.code}, not ${code}:\n${w.shell.out}\n${w.shell.err}`)
  })

  define('nothing running {string} is in the queue', async (w, line) => {
    const said = await w.status()
    check(!said.text.includes(`sh -c ${line}`), `${line} is in the queue:\n${said.text}`)
  })

  define('the queue has a typecheck run of {string}', async (w, line) => {
    const said = await w.status()
    const run = said.text.split('\n\n').flatMap((one) => one.split(/\n(?=r\S+ — )/)).find((one) => one.includes(`sh -c ${line}`))
    check(Boolean(run), `no run of ${line} is in the queue:\n${said.text}`)
    has(run!, '(typecheck)', 'its run')
  })
})

/* The person's page. */
const page = defineSteps<QueueWorld>((define) => {

  define('I move {string} to the top on the page', async (w, label) => {
    const said = await w.act({ op: 'move', id: w.id(label as string), to: 'top' })
    check(!said.refused, said.text)
  })

  define('I cancel {string} on the page', async (w, label) => {
    const said = await w.act({ op: 'cancel', id: w.id(label as string) })
    check(!said.refused, said.text)
  })

  define('I open the output of {string} on the page', async (w, label) => {
    await w.page('/api/output', label as string)
  })

  define('I open the full log of {string} on the page', async (w, label) => {
    await w.page('/api/log', label as string)
  })

  define('I read {string}', (w, words) => {
    has(w.read, words as string, 'what I read')
  })
})

/* The project's run results. */
const results = defineSteps<QueueWorld>((define) => {

  define(`the project's run results say {string} passed`, (w, label) => {
    const runs = readRuns(w.project)
    const run = runs.find((one) => one.id === w.id(label as string))
    check(Boolean(run), `the project's run results have no ${label}: ${JSON.stringify(runs)}`)
    check(run!.state === 'passed', `${label} is ${run!.state} in the project's run results`)
  })
})

/* The doors. */
const doors = defineSteps<QueueWorld>((define) => {

  define('a page asks the MCP door to queue {string}', async (w, line) => {
    await w.tool('queue_run', { command: ['sh', '-c', line], cwd: w.project, label: 'from a page' }, { origin: 'https://example.com', 'sec-fetch-site': 'cross-site' })
  })

  define('the page is refused', async (w) => {
    check(w.said.status === 403, `the page was answered ${w.said.status}:\n${w.said.text}`)
    const said = await w.status()
    check(!said.text.includes('"from a page"'), `the page's run is in the queue:\n${said.text}`)
  })

  define(`a program without the token asks the CLI's door to queue {string}`, async (w, line) => {
    await w.post('/api/queue/run', { argv: ['sh', '-c', line], cwd: w.project, label: 'without the token' })
  })

  define('the program is refused', async (w) => {
    check(w.said.status === 403, `the program was answered ${w.said.status}:\n${w.said.text}`)
    has(w.said.text, 'needs the token', 'the answer')
    const said = await w.status()
    check(!said.text.includes('"without the token"'), `its run is in the queue:\n${said.text}`)
  })
})

/* Dev servers and skills. */
const leases = defineSteps<QueueWorld>((define) => {

  define('an agent leases a dev server labelled {string}', async (w, label) => {
    await w.lease(label as string)
  })

  define('the agent is told the port it runs on', (w) => {
    check(!w.said.refused, w.said.text)
    check(w.port > 0, `no port was said:\n${w.said.text}`)
  })

  define('the dev server {string} answers on that port', async (w, label) => {
    const end = Date.now() + 15_000
    for (;;) {
      const text = await fetch(`http://127.0.0.1:${w.port}/`).then((one) => one.text()).catch(() => null)
      if (text === `the dev server of ${label}`) return
      if (Date.now() > end) throw new Error(`nothing answered on port ${w.port} as ${label}'s dev server (it said ${JSON.stringify(text)})`)
      await new Promise((done) => setTimeout(done, 200))
    }
  })

  define('the agent releases {string}', async (w, label) => {
    const lease = w.leaseOf(label as string)
    await w.tool('queue_cancel', { id: lease.id, key: lease.key })
  })

  define('nothing answers on that port any more', async (w) => {
    const end = Date.now() + 10_000
    for (;;) {
      const answered = await fetch(`http://127.0.0.1:${w.port}/`).then(() => true).catch(() => false)
      if (!answered) return
      if (Date.now() > end) throw new Error(`port ${w.port} still answers`)
      await new Promise((done) => setTimeout(done, 200))
    }
  })

  define('an agent reads the skill {string}', async (w, name) => {
    await w.skill(name as string)
  })
})

/** The sentences of the features in this folder, bound to the real module through the world. */
export const steps = [...where, ...agent, ...acts, ...reads, ...shell, ...page, ...results, ...doors, ...leases]

/** The ids of the use cases in `docs/use-cases.md`, in order. */
export function knownUseCases(file: string): string[] {
  return [...readFileSync(file, 'utf8').matchAll(/\*\*(UC-QUEUE-\d+)\*\*/g)].map((one) => one[1]!)
}
