import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { beforeInfo } from 'kehikot-module-protocol/serve'

import { parseCancel } from '../bin/kehikot-queue.ts'
import { ASK, mcp, noticeFor, tools } from '../doors.ts'
import { cliDoor, TOKEN_HEADER } from '../queue/cli-door.ts'
import { cliToken } from '../queue/machine.ts'
import { NOT_YOURS, Queue, type Ask } from '../queue/queue.ts'
import { reasonOf, REASON_MOST } from '../queue/who.ts'

/*
 * Issue #60: any caller may cancel any run. One that is not its own takes a reason; the run keeps who
 * cancelled it (session, place) and why, and the session that asked reads it when it waits, reads its
 * status, or is told. One rule for every caller: no list of who may.
 */
const made: string[] = []
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const one of cleanup.splice(0)) one()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
  ASK.options = {}
})
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-cancel-any-'))
  made.push(dir)
  return dir
}
const queueIn = (over: Partial<ConstructorParameters<typeof Queue>[0]> = {}) => {
  const q = new Queue({ dir: scratch(), capacity: () => ({ most: 6, idleAbove: 30, waitMs: 600_000 }), busy: () => ({ load: 0, idle: null, pressure: null }), ...over })
  cleanup.push(() => q.stop())
  return q
}

const MINE = 'sess-mine-0000-1111'
const OTHER = 'sess-other-2222-3333'
const PLACE = 'P'.repeat(32)
const THEIR_PLACE = 'T'.repeat(32)
const SLEEP = ['sh', '-c', 'sleep 5']
const ask = (asker: Ask['asker'], argv = SLEEP): Ask => ({ argv, cwd: tmpdir(), env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, kind: 'verify', label: 'bun run db:migrate', refs: [], epic: null, project: null, asker })
const shellOf = (session: string | null): Ask['asker'] => ({ via: 'cli', said: 'a shell, in /tmp', token: null, conversation: null, session, agent: session ? 'Claude Code' : null })
const agentOf = (token: string, conversation: string): Ask['asker'] => ({ via: 'mcp', said: 'an agent session', token, conversation })

/** A host that knows two place tokens: this caller's (MINE) and the other session's. */
const host = (async (url: string | URL | Request) => {
  const said = String(url)
  if (!said.includes('/host/place')) return new Response('no', { status: 404 })
  const which = said.includes(PLACE) ? { token: PLACE, conversation: MINE } : said.includes(THEIR_PLACE) ? { token: THEIR_PLACE, conversation: OTHER } : null
  if (!which) return Response.json({ ok: false })
  return Response.json({ ok: true, place: { ...which, projectId: 'project-scratch-1', project: tmpdir(), projectName: 'Scratch', epic: 'queue', parts: [], kehikko: null } })
}) as typeof fetch

const tool = async (q: Queue, name: string, args: Record<string, unknown>, place: string | null) => {
  const reply = await mcp({ id: 1, method: 'tools/call', params: { name, arguments: args } }, new URLSearchParams(place ? `kehikot-place=${place}` : ''), q)
  const result = (reply.body as { result: { content: { text: string }[]; isError?: boolean } }).result
  return { text: result.content[0]!.text, error: result.isError === true }
}

describe('the queue: cancelling a run that is not yours', () => {
  test('refused without a reason, in words that say how; cancelled with one, kept on the run with who and why, and its session told', () => {
    const told: string[] = []
    const q = queueIn({ ended: (run) => told.push(run.id) })
    const run = q.enqueue(ask(shellOf(OTHER)))
    for (const reason of [undefined, null, '', '   \n ']) {
      expect(q.cancel(run.id, { conversation: MINE, reason })).toBe(NOT_YOURS)
    }
    expect(NOT_YOURS).toContain('reason')
    expect(q.get(run.id)?.state).toBe('running')
    expect(q.cancel(run.id, { conversation: MINE, place: 'Scratch › queue', reason: '  idle in its slot\nfor an hour, holding the restart ' })).toBeNull()
    const cancelled = q.get(run.id)!
    expect(cancelled.state).toBe('cancelled')
    expect(cancelled.cancelledBy).toEqual({ session: MINE, place: 'Scratch › queue', reason: 'idle in its slot for an hour, holding the restart' })
    expect(cancelled.why).toBe('Cancelled by session sess-min in Scratch › queue: idle in its slot for an hour, holding the restart')
    /* News to the session that asked: told, as a run the person cancelled is. */
    expect(told).toEqual([run.id])
    /* The view anyone reads carries it; the key never. */
    expect(q.view(cancelled).cancelledBy?.reason).toContain('idle in its slot')
  })

  test('the same rule for every run: a hook\'s, the person\'s own shell, another agent\'s, a held app restart', async () => {
    const released: boolean[] = []
    const q = queueIn({ release: async (_token, go) => (released.push(go), null) })
    const hook = q.enqueue(ask({ via: 'cli', said: 'pre-push hook, in /tmp', token: null, conversation: null }))
    const person = q.enqueue(ask(shellOf(null)))
    const agent = q.enqueue(ask(agentOf(THEIR_PLACE, OTHER)))
    q.hold('abcdefghij0123456789', 'Restart Kehikot', { via: 'mcp', said: 'Kehikot itself', token: null, conversation: null })
    const restart = q.list().find((one) => one.kind === 'restart')!
    /* The restart first: with nothing left running, it would go. */
    for (const id of [restart.id, hook.id, person.id, agent.id]) {
      expect(q.cancel(id, { token: PLACE, conversation: MINE })).toBe(NOT_YOURS)
      expect(q.cancel(id, { token: PLACE, conversation: MINE, reason: 'the person asked me to' })).toBeNull()
      expect(q.get(id)?.why).toBe('Cancelled by session sess-min: the person asked me to')
    }
    await Bun.sleep(10)
    expect(released).toEqual([false])
  })

  test('your own run needs no reason, is not told back to you, and keeps no canceller', () => {
    const told: string[] = []
    const q = queueIn({ ended: (run) => told.push(run.id) })
    const run = q.enqueue(ask(shellOf(MINE)))
    expect(q.cancel(run.id, { conversation: MINE })).toBeNull()
    expect(q.get(run.id)?.cancelledBy).toBeUndefined()
    expect(q.get(run.id)?.why).toBe('Cancelled by the session that asked for it.')
    expect(told).toEqual([])
  })

  test('a caller with no session and no place is named as such, and the reason is bounded text', () => {
    const q = queueIn()
    const run = q.enqueue(ask(shellOf(OTHER)))
    expect(q.cancel(run.id, { reason: `<b>${'x'.repeat(1000)}</b>` })).toBeNull()
    expect(q.get(run.id)?.why).toStartWith('Cancelled by a caller that named no session: <b>')
    expect(q.get(run.id)?.cancelledBy?.reason).toHaveLength(REASON_MOST)
    expect(reasonOf(42)).toBeNull()
  })

  test('kept across a restart of the queue', () => {
    const dir = scratch()
    const first = new Queue({ dir, capacity: () => ({ most: 6, idleAbove: 30, waitMs: 600_000 }), busy: () => ({ load: 0, idle: null, pressure: null }) })
    const run = first.enqueue(ask(shellOf(OTHER)))
    first.cancel(run.id, { conversation: MINE, place: 'Scratch › queue', reason: 'stuck' })
    first.stop()
    const second = new Queue({ dir, capacity: () => ({ most: 6, idleAbove: 30, waitMs: 600_000 }), busy: () => ({ load: 0, idle: null, pressure: null }) })
    cleanup.push(() => second.stop())
    expect(second.get(run.id)?.cancelledBy).toEqual({ session: MINE, place: 'Scratch › queue', reason: 'stuck' })
  })
})

describe('queue_cancel, for any run', () => {
  test('another session\'s run: refused without a reason, cancelled with one; that session reads who and why in queue_wait and queue_status, and in its report', async () => {
    const q = queueIn()
    ASK.options = { fetch: host, env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' } }
    const theirs = q.enqueue(ask(agentOf(THEIR_PLACE, OTHER)))
    const refused = await tool(q, 'queue_cancel', { id: theirs.id }, PLACE)
    expect(refused.error).toBe(true)
    expect(refused.text).toContain('say why')
    expect(q.get(theirs.id)?.state).toBe('running')

    const done = await tool(q, 'queue_cancel', { id: theirs.id, reason: 'idle in its slot for an hour' }, PLACE)
    expect(done.error).toBe(false)
    expect(done.text).toContain('Cancelled by session sess-min in Scratch › queue: idle in its slot for an hour')
    expect(q.get(theirs.id)?.cancelledBy).toEqual({ session: MINE, place: 'Scratch › queue', reason: 'idle in its slot for an hour' })

    const said = 'Cancelled by session sess-min in Scratch › queue: idle in its slot for an hour'
    expect((await tool(q, 'queue_status', { id: theirs.id }, THEIR_PLACE)).text).toContain(said)
    expect((await tool(q, 'queue_wait', { id: theirs.id, timeout_seconds: 1 }, THEIR_PLACE)).text).toContain(said)
    expect(noticeFor(q.get(theirs.id)!)).toContain(said)
  })

  test('the tool says so: any run, a reason for another\'s, who and why kept and told', () => {
    const cancel = tools().find((one) => one.name === 'queue_cancel')!
    expect(cancel.description).toContain('Cancel any run')
    expect(cancel.description).toContain('needs a reason')
    expect(cancel.description).not.toContain('The person cancels any run on the Queue page')
    expect(Object.keys(cancel.inputSchema.properties)).toContain('reason')
    expect((cancel.inputSchema as { required?: string[] }).required).toEqual(['id'])
  })
})

const TOKEN = 'A'.repeat(43)
const post = (q: Queue, body: Record<string, unknown>) => {
  const request = new Request('http://127.0.0.1:8110/api/queue/cancel', { method: 'POST', headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN }, body: JSON.stringify(body) })
  return cliDoor({ queue: () => q, token: () => TOKEN, ask: () => ({ fetch: host, env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' }, keepMs: 0 }) })(request, beforeInfo(request))
}

describe('the CLI door\'s cancel, for any run', () => {
  test('with a reason, another session\'s run is cancelled and keeps the shell\'s session and the place the host named', async () => {
    const q = queueIn()
    const a = q.enqueue(ask(shellOf(OTHER)))
    expect((await post(q, { id: a.id, session: MINE }))?.status).toBe(400)
    expect((await post(q, { id: a.id, session: MINE, reason: 'stuck' }))?.status).toBe(200)
    expect(q.get(a.id)?.cancelledBy).toEqual({ session: MINE, place: null, reason: 'stuck' })
    const b = q.enqueue(ask(shellOf(OTHER)))
    expect((await post(q, { id: b.id, place: PLACE, reason: 'stuck' }))?.status).toBe(200)
    expect(q.get(b.id)?.cancelledBy).toEqual({ session: MINE, place: 'Scratch › queue', reason: 'stuck' })
  })
})

describe('kehikot-queue cancel --reason', () => {
  test('reads the reason', () => {
    expect(parseCancel(['--reason', 'stuck for an hour', 'r1a2b3'], {})).toEqual({ id: 'r1a2b3', session: null, reason: 'stuck for an hour' })
    expect(parseCancel(['r1a2b3', '--reason', '  '], {})).toEqual({ id: 'r1a2b3', session: null })
  })

  const CLI = join(import.meta.dirname, '..', 'bin', 'kehikot-queue')
  test('cancels another session\'s run with a reason, from a shell that names no session; without one, says how', async () => {
    const queueDir = scratch()
    const token = cliToken(queueDir)
    const q = queueIn()
    const door = cliDoor({ queue: () => q, token: () => token, ask: () => ({ fetch: host, env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' }, keepMs: 0 }) })
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname === '/healthz') return Response.json({ ok: true, id: 'kehikot.queue' })
        return (await door(request, beforeInfo(request))) ?? new Response('no', { status: 404 })
      },
    })
    cleanup.push(() => server.stop(true))
    const env = { PATH: process.env.PATH!, HOME: scratch(), KEHIKOT_ORIGINS: 'http://127.0.0.1:9', KEHIKOT_QUEUE_PATIENCE: '0', KEHIKOT_QUEUE_URL: `http://127.0.0.1:${server.port}`, KEHIKOT_QUEUE_DIR: queueDir, KEHIKOT_MODULES_DIR: scratch() }
    const cli = async (args: string[]) => {
      const child = Bun.spawn([CLI, ...args], { env, stdout: 'pipe', stderr: 'pipe', cwd: tmpdir() })
      const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited])
      return { err, code }
    }
    const run = q.enqueue(ask(shellOf(OTHER)))
    const without = await cli(['cancel', run.id])
    expect(without.code).toBe(2)
    expect(without.err).toContain('--reason')
    expect(q.get(run.id)?.state).toBe('running')
    const got = await cli(['cancel', '--reason', 'holds up the restart', run.id])
    expect(got.err).toContain(`${run.id} cancelled.`)
    expect(got.code).toBe(0)
    expect(q.get(run.id)?.why).toBe('Cancelled by a caller that named no session: holds up the restart')
  })
})
