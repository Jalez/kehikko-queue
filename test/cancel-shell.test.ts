import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { beforeInfo } from 'kehikot-module-protocol/serve'

import { parseCancel } from '../bin/kehikot-queue.ts'
import { ASK, mcp, tools } from '../doors.ts'
import { cliDoor, TOKEN_HEADER } from '../queue/cli-door.ts'
import { cliToken } from '../queue/machine.ts'
import { NOT_YOURS, Queue, type Ask } from '../queue/queue.ts'
import { sessionIdOf, whoAsked } from '../queue/who.ts'

/*
 * Issue #55: a run asked for from an agent's shell is cancelled by that agent's session, through
 * `queue_cancel` or `kehikot-queue cancel`, and by no other session, and never the person's.
 */
const made: string[] = []
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const one of cleanup.splice(0)) one()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
  ASK.options = {}
})
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-cancel-shell-'))
  made.push(dir)
  return dir
}
const queueIn = (dir = scratch(), most = 6) => {
  const q = new Queue({ dir, capacity: () => ({ most, idleAbove: 30, waitMs: 600_000 }), busy: () => ({ load: 0, idle: null, pressure: null }) })
  cleanup.push(() => q.stop())
  return q
}

const SLEEP = ['sh', '-c', 'sleep 5']
const shell = (session: string | null, over: Partial<Ask['asker']> = {}): Ask['asker'] => ({ via: 'cli', said: 'a Claude Code session\'s shell, in /tmp', token: null, conversation: null, session, agent: 'Claude Code', ...over })
const ask = (asker: Ask['asker']): Ask => ({ argv: SLEEP, cwd: tmpdir(), env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, kind: 'verify', label: 'harmless', refs: [], epic: null, project: null, asker })

const MINE = 'sess-mine-0000-1111'
const OTHER = 'sess-other-2222-3333'

describe('who a run belongs to, as status names it', () => {
  test('the session it said, else the conversation of its place; none for a hook or a terminal', () => {
    expect(sessionIdOf(shell(MINE))).toBe(MINE)
    expect(sessionIdOf(shell(null, { conversation: OTHER }))).toBe(OTHER)
    expect(sessionIdOf(shell(null))).toBeNull()
    expect(whoAsked(shell(MINE))).toBe('Claude Code (session sess-min)')
  })
})

describe('the queue: a run a shell asked for', () => {
  test('is cancelled by the session it belongs to, as the host names it or as the shell names itself', () => {
    const q = queueIn()
    const a = q.enqueue(ask(shell(MINE)))
    expect(q.cancel(a.id, { conversation: MINE })).toBeNull()
    expect(q.get(a.id)?.state).toBe('cancelled')
    const b = q.enqueue(ask(shell(MINE)))
    expect(q.cancel(b.id, { shell: MINE })).toBeNull()
    /* A shell run whose session is only its place's conversation. */
    const c = q.enqueue(ask(shell(null, { conversation: MINE })))
    expect(q.cancel(c.id, { conversation: MINE })).toBeNull()
  })

  test('is refused to another session, with the way out said', () => {
    const q = queueIn()
    const run = q.enqueue(ask(shell(MINE)))
    for (const by of [{ conversation: OTHER }, { shell: OTHER }, { conversation: OTHER, shell: OTHER }, { key: 'wrong' }, {}]) {
      expect(q.cancel(run.id, by)).toBe(NOT_YOURS)
    }
    expect(q.get(run.id)?.state).toBe('running')
    expect(NOT_YOURS).toContain('stopping that command cancels the run')
    expect(NOT_YOURS).toContain('--session')
  })

  test('the person\'s runs, and a hook\'s, name no session, so no session can cancel them', () => {
    const q = queueIn()
    const person = q.enqueue(ask(shell(null, { said: 'a shell, in /tmp', agent: null })))
    const hook = q.enqueue(ask({ via: 'cli', said: 'pre-push hook, in /tmp', token: null, conversation: null }))
    for (const id of [person.id, hook.id]) {
      for (const by of [{ conversation: MINE }, { shell: MINE }, { conversation: '' }, { shell: '' }, { conversation: null, shell: null }]) {
        expect(q.cancel(id, by)).toBe(NOT_YOURS)
      }
    }
    expect(q.cancel(person.id, { person: true })).toBeNull()
    expect(q.cancel(hook.id, { person: true })).toBeNull()
  })

  test('only a shell\'s run is reached by a conversation: another conversation\'s agent call is not', () => {
    const q = queueIn()
    const agent = q.enqueue(ask({ via: 'mcp', said: 'an agent session', token: 'tok-long-enough-token-0123456789', conversation: MINE }))
    expect(q.cancel(agent.id, { conversation: MINE })).toBe(NOT_YOURS)
    expect(q.cancel(agent.id, { shell: MINE })).toBe(NOT_YOURS)
    expect(q.cancel(agent.id, { token: 'tok-long-enough-token-0123456789' })).toBeNull()
  })

  test('a restart of the queue keeps who it belongs to', async () => {
    const dir = scratch()
    const first = queueIn(dir)
    const run = first.enqueue(ask(shell(MINE)))
    first.stop()
    const second = queueIn(dir)
    expect(second.get(run.id)?.state).toBe('running')
    expect(second.cancel(run.id, { conversation: OTHER })).toBe(NOT_YOURS)
    expect(second.get(run.id)?.state).toBe('running')
    expect(second.cancel(run.id, { conversation: MINE })).toBeNull()
    expect(second.get(run.id)?.state).toBe('cancelled')
  })
})

const PLACE = 'P'.repeat(32)
const STRANGER = 'S'.repeat(32)
/** A host that answers for one place token only, as the real one does: an unknown token has no place. */
const host = (conversation: string | null) =>
  (async (url: string | URL | Request) => {
    if (String(url).includes('/host/place')) {
      if (!String(url).includes(PLACE)) return Response.json({ ok: false })
      return Response.json({ ok: true, place: { token: PLACE, ...(conversation ? { conversation } : {}), projectId: 'project-scratch-1', project: tmpdir(), projectName: 'Scratch', epic: 'queue', parts: [], kehikko: null } })
    }
    return new Response('no', { status: 404 })
  }) as typeof fetch

const call = async (q: Queue, args: Record<string, unknown>, query = '') => {
  const reply = await mcp({ id: 1, method: 'tools/call', params: { name: 'queue_cancel', arguments: args } }, new URLSearchParams(query), q)
  const result = (reply.body as { result: { content: { text: string }[]; isError?: boolean } }).result
  return { text: result.content[0]!.text, error: result.isError === true }
}

describe('queue_cancel, from the agent session that asked from its shell', () => {
  test('cancels it by the place the host names, and says what counts', async () => {
    const q = queueIn()
    ASK.options = { fetch: host(MINE), env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' } }
    const run = q.enqueue(ask(shell(MINE)))
    expect((await call(q, { id: run.id }, `kehikot-place=${PLACE}`)).text).toContain('Cancelled')
    expect(q.get(run.id)?.state).toBe('cancelled')
    expect(tools().find((one) => one.name === 'queue_cancel')!.description).toContain('shell of this agent session')
  })

  test('never another session\'s run, nor the person\'s', async () => {
    const q = queueIn()
    ASK.options = { fetch: host(MINE), env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' } }
    const theirs = q.enqueue(ask(shell(OTHER)))
    const person = q.enqueue(ask(shell(null, { said: 'a shell, in /tmp', agent: null })))
    for (const id of [theirs.id, person.id]) {
      const got = await call(q, { id }, `kehikot-place=${PLACE}`)
      expect(got.error).toBe(true)
      expect(got.text).toContain('stopping that command cancels the run')
      expect(got.text).toContain('--session')
    }
    expect([q.get(theirs.id)?.state, q.get(person.id)?.state]).toEqual(['running', 'running'])
  })

  test('a name sent in the call is no authority: not a session, a conversation, an owner, a token or an id with more in it', async () => {
    const q = queueIn()
    ASK.options = { fetch: host(OTHER), env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' } }
    const run = q.enqueue(ask(shell(MINE)))
    const forged = [
      { id: run.id, session: MINE },
      { id: run.id, conversation: MINE, shell: MINE, owner: MINE },
      { id: run.id, asker: { session: MINE, conversation: MINE } },
      { id: `${run.id} `, session: MINE },
      { id: `${run.id}${'x'.repeat(100)}`, session: MINE },
    ]
    for (const args of forged) {
      expect((await call(q, args, `kehikot-place=${PLACE}`)).error).toBe(true)
      /* Without a place at all, or with a token the host does not know. */
      expect((await call(q, args)).error).toBe(true)
      expect((await call(q, args, `kehikot-place=${STRANGER}`)).error).toBe(true)
    }
    /* A real place token that is another session's, even with a name that would match. */
    expect((await call(q, { id: run.id, session: MINE }, `kehikot-place=${STRANGER}`)).error).toBe(true)
    expect(q.get(run.id)?.state).toBe('running')
  })

  test('a place the host knows no conversation for owns no shell\'s run', async () => {
    const q = queueIn()
    ASK.options = { fetch: host(null), env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' } }
    const run = q.enqueue(ask(shell(MINE)))
    expect((await call(q, { id: run.id }, `kehikot-place=${PLACE}`)).error).toBe(true)
  })
})

const TOKEN = 'A'.repeat(43)
const post = (q: Queue, body: Record<string, unknown>, fetchOf: typeof fetch = host(MINE)) => {
  const request = new Request('http://127.0.0.1:8110/api/queue/cancel', { method: 'POST', headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN }, body: JSON.stringify(body) })
  return cliDoor({ queue: () => q, token: () => TOKEN, ask: () => ({ fetch: fetchOf, env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' }, keepMs: 0 }) })(request, beforeInfo(request))
}

describe('the CLI door\'s cancel, for a shell of the session that asked', () => {
  test('by the session the shell names, or by its place token', async () => {
    const q = queueIn()
    const a = q.enqueue(ask(shell(MINE)))
    expect((await post(q, { id: a.id, session: MINE }))?.status).toBe(200)
    expect(q.get(a.id)?.state).toBe('cancelled')
    const b = q.enqueue(ask(shell(MINE)))
    expect((await post(q, { id: b.id, place: PLACE }))?.status).toBe(200)
    expect(q.get(b.id)?.state).toBe('cancelled')
  })

  test('not another session\'s run, the person\'s, a forged place, or a name with the id changed', async () => {
    const q = queueIn()
    const theirs = q.enqueue(ask(shell(OTHER)))
    const person = q.enqueue(ask(shell(null, { said: 'a shell, in /tmp', agent: null })))
    const mine = q.enqueue(ask(shell(MINE)))
    for (const body of [
      { id: theirs.id, session: MINE },
      { id: theirs.id, place: PLACE },
      { id: person.id, session: MINE },
      { id: person.id, place: PLACE },
      { id: mine.id, session: OTHER },
      { id: mine.id, place: STRANGER },
      { id: mine.id, place: STRANGER, session: OTHER },
      { id: mine.id, session: { toString: 'x' } },
      { id: `${mine.id}x`, session: MINE },
      { session: MINE },
    ]) {
      const answer = await post(q, body)
      expect(answer?.status).toBe(400)
    }
    expect([theirs, person, mine].map((one) => q.get(one.id)?.state)).toEqual(['running', 'running', 'running'])
    const refused = (await (await post(q, { id: theirs.id, session: MINE }))!.json()) as { error: string }
    expect(refused.error).toBe(NOT_YOURS)
  })
})

describe('kehikot-queue cancel', () => {
  test('reads the run and the session as run does, and says what is wrong', () => {
    expect(parseCancel(['r1a2b3'], { KEHIKOT_SESSION_ID: MINE })).toEqual({ id: 'r1a2b3', session: MINE })
    expect(parseCancel(['--session', OTHER, 'r1a2b3'], { KEHIKOT_SESSION_ID: MINE })).toEqual({ id: 'r1a2b3', session: OTHER })
    expect(parseCancel(['r1a2b3'], {})).toEqual({ id: 'r1a2b3', session: null })
    for (const bad of [[], ['a', 'b'], ['r1/../x'], ['--nope', 'r1']]) expect(typeof parseCancel(bad, {})).toBe('string')
  })

  const CLI = join(import.meta.dirname, '..', 'bin', 'kehikot-queue')
  async function cli(args: string[], env: Record<string, string>) {
    const child = Bun.spawn([CLI, ...args], { env: { PATH: process.env.PATH!, HOME: scratch(), KEHIKOT_ORIGINS: 'http://127.0.0.1:9', KEHIKOT_QUEUE_PATIENCE: '0', ...env }, stdout: 'pipe', stderr: 'pipe', cwd: tmpdir() })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    return { out, err, code }
  }
  function serve() {
    const queueDir = scratch()
    const token = cliToken(queueDir)
    const q = new Queue({ dir: join(queueDir, 'state'), capacity: () => ({ most: 6, idleAbove: 30, waitMs: 600_000 }), busy: () => ({ load: 0, idle: null, pressure: null }) })
    const door = cliDoor({ queue: () => q, token: () => token, ask: () => ({ fetch: host(MINE), env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' }, keepMs: 0 }) })
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname === '/healthz') return Response.json({ ok: true, id: 'kehikot.queue' })
        return (await door(request, beforeInfo(request))) ?? new Response('no', { status: 404 })
      },
    })
    cleanup.push(() => {
      q.stop()
      server.stop(true)
    })
    return { q, env: { KEHIKOT_QUEUE_URL: `http://127.0.0.1:${server.port}`, KEHIKOT_QUEUE_DIR: queueDir, KEHIKOT_MODULES_DIR: scratch() } }
  }

  test('cancels the run its own session asked for, and exits 0', async () => {
    const { q, env } = serve()
    const run = q.enqueue(ask(shell(MINE)))
    const got = await cli(['cancel', run.id], { ...env, KEHIKOT_SESSION_ID: MINE })
    expect(got.err).toContain(`${run.id} cancelled.`)
    expect(got.code).toBe(0)
    expect(q.get(run.id)?.state).toBe('cancelled')
  })

  test('says why not for another session\'s run, and leaves it running', async () => {
    const { q, env } = serve()
    const run = q.enqueue(ask(shell(OTHER)))
    const got = await cli(['cancel', run.id], { ...env, KEHIKOT_SESSION_ID: MINE })
    expect(got.code).toBe(1)
    expect(got.err).toContain('not yours to cancel')
    expect(got.err).toContain('stopping that command cancels the run')
    expect(q.get(run.id)?.state).toBe('running')
  })

  test('a shell that does not say its session is told so, and asks nothing', async () => {
    const { q, env } = serve()
    const run = q.enqueue(ask(shell(MINE)))
    const got = await cli(['cancel', run.id], env)
    expect(got.code).toBe(2)
    expect(got.err).toContain('does not say which session')
    expect(q.get(run.id)?.state).toBe('running')
  })

  test('the usage line lists it', async () => {
    const got = await cli([], {})
    expect(got.err).toContain('kehikot-queue cancel [--session ID] [--reason TEXT] ID')
  })
})
