import { spaceRunSchema, spaceWaitingSchema } from 'kehikot-module-protocol'
import { until } from 'kehikot-module-protocol/testing'
import { defineSteps } from 'kehikot-module-protocol/testing/gherkin'

import { countSaid, projectNames, runSaid, waitingSaid } from '../src/space-runs.ts'
import { AGENT_CONVERSATION, AGENT_TOKEN, type QueueWorld } from './world.ts'

/**
 * What Queue asks of Kehikot and Kehikot of Queue, against the protocol's stand-in Kehikot (`fakeKehikot`): the runs
 * spaces started (Space runs), a result told to the session that asked, and an app restart held behind the runs.
 */

function check(ok: boolean, why: string): void {
  if (!ok) throw new Error(why)
}

/** How long a scenario gives Queue to tell a session, past its one-second read window (`machine.ts`). */
const TOLD_WITHIN_MS = 15_000

/* Kehikot's side, as the scenario sets it. */
const kehikot = defineSteps<QueueWorld>((define) => {
  define("the agent's conversation is placed in Kehikot", async (w) => {
    await w.place()
  })

  define('in Kehikot, the space {string} has a run at work: {string} in Claude', async (w, space, title) => {
    const host = await w.kehikot()
    const path = host.add([], space as string)
    host.runs.push(spaceRunSchema.parse({ id: `run-${host.runs.length + 1}`, space: path, title, module: 'kehikot.claude', session: AGENT_CONVERSATION, since: new Date().toISOString() }))
  })

  define('in Kehikot, a start {string} waits in the space {string} for the at-work limit, {int} of {int}', async (w, title, space, count, of) => {
    const host = await w.kehikot()
    const path = host.add([], space as string)
    host.waiting.push(spaceWaitingSchema.parse({ id: `wait-${host.waiting.length + 1}`, space: path, title, queue: [], place: 1, since: new Date().toISOString(), waits: { limit: 'at-work', count, of } }))
  })

  define('Kehikot asks Queue to hold its restart {string}', async (w, label) => {
    const said = await w.holdRestart(label as string)
    check(said.held, `Queue did not hold the restart: ${said.why || JSON.stringify(said)}`)
  })
})

/* What Kehikot was told. */
const told = defineSteps<QueueWorld>((define) => {
  define("the agent's conversation is told in one line {string}", async (w, words) => {
    const host = await w.kehikot()
    await until(() => host.toldTo(AGENT_TOKEN).length > 0, { within: TOLD_WITHIN_MS, every: 100, what: 'a notice to the agent’s conversation' })
    const notices = host.toldTo(AGENT_TOKEN)
    check(notices.length === 1, `the conversation was told ${notices.length} times: ${JSON.stringify(notices.map((one) => one.body))}`)
    const body = notices[0]!.body
    check(!body.includes('\n'), `the notice is more than one line:\n${body}`)
    check(body.includes(words as string), `the notice does not say ${JSON.stringify(words)}: ${body}`)
  })

  define("the agent's conversation is told nothing of {string}", async (w, label) => {
    const host = await w.kehikot()
    /* Told, it would be within the read window and a send: wait well past both, then look. */
    await new Promise((done) => setTimeout(done, 4_000))
    const about = host.toldTo(AGENT_TOKEN).filter((one) => one.body.includes(JSON.stringify(label)))
    check(about.length === 0, `the conversation was told: ${JSON.stringify(about.map((one) => one.body))}`)
  })

  define('Queue holds it behind {int} run', async (w, ahead) => {
    const host = await w.kehikot()
    check(host.restart !== null && w.restartHeld?.ahead === ahead, `Queue answered ${JSON.stringify(w.restartHeld)}`)
  })

  define('queue_status says everything after the app restart waits for it, and that it waits for {string}', async (w, label) => {
    const said = await w.status()
    check(said.text.includes('Everything after the app restart waits for it.'), `queue_status does not say the restart holds the line:\n${said.text}`)
    check(said.text.includes(`restarts Kehikot when ${JSON.stringify(label)}`), `queue_status does not say the restart waits for ${label}:\n${said.text}`)
  })

  define('Kehikot is told the restart may go now', async (w) => {
    const host = await w.kehikot()
    await until(() => host.released.length > 0, { within: TOLD_WITHIN_MS, every: 100, what: 'restart.release' })
    const last = host.released.at(-1)!
    check(last.go && last.outcome === 'restarting', `Kehikot was told ${JSON.stringify(last)}`)
  })

  define('Kehikot is told the restart is called off', async (w) => {
    const host = await w.kehikot()
    await until(() => host.released.length > 0, { within: TOLD_WITHIN_MS, every: 100, what: 'restart.release' })
    const last = host.released.at(-1)!
    check(!last.go && last.outcome === 'cancelled', `Kehikot was told ${JSON.stringify(last)}`)
  })
})

/* The person's page. */
const page = defineSteps<QueueWorld>((define) => {
  define('I look at Space runs on the page', async (w) => {
    await w.lookAtSpaceRuns()
  })

  define('Space runs counts {string}', (w, words) => {
    check(w.spaceRuns !== null, 'Space runs drew nothing')
    check(countSaid(w.spaceRuns!) === words, `Space runs counts ${JSON.stringify(countSaid(w.spaceRuns!))}`)
  })

  define('Space runs shows {string} at work, in {string}', (w, title, detail) => {
    const names = projectNames(w.spaceRuns!)
    const lines = (w.spaceRuns?.runs ?? []).map((one) => runSaid(one, names))
    check(lines.some((one) => one.title === title && one.detail.startsWith(detail as string)), `Space runs shows at work: ${JSON.stringify(lines)}`)
  })

  define('Space runs shows {string} waiting {string}: {string}', (w, title, place, why) => {
    const names = projectNames(w.spaceRuns!)
    const lines = (w.spaceRuns?.waiting ?? []).map((one) => waitingSaid(one, names))
    check(lines.some((one) => one.title === title && one.place === place && one.why === why), `Space runs shows waiting: ${JSON.stringify(lines)}`)
  })

  define('I cancel the start {string} in Space runs', async (w, title) => {
    await w.cancelStart(title as string)
    check(w.read === '', `the page said: ${w.read}`)
  })

  define('Space runs shows nothing waiting', (w) => {
    check((w.spaceRuns?.waiting ?? []).length === 0, `Space runs still shows waiting: ${JSON.stringify(w.spaceRuns?.waiting)}`)
  })

  define('I cancel the app restart on the page', async (w) => {
    const said = await w.act({ op: 'cancel', id: w.restart() })
    check(!said.refused, said.text)
  })
})

export const kehikotSteps = [...kehikot, ...told, ...page]
