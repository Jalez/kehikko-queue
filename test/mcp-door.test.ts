import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { beforeHandler, doorsHandler, type DoorHandler } from 'kehikot-module-protocol/serve'

import { answer, BUILD, DIR, MANIFEST, TICKET, isOurs, stream, toldOf, useQueue } from '../doors.ts'
import { RUNS_EVENTS, sampling, stopWatching } from '../live.ts'
import { QUEUE_DOOR } from '../queue/door.ts'
import { Queue } from '../queue/queue.ts'

/*
 * The MCP door answers at once on the server a host starts for a checkout (Vite: node's request, the
 * queue's door in front of the protocol's doors), while a page follows the queue and the sampler runs.
 *
 * 0.20.22 regression: the door in front read a `/mcp` body to see whether it was a `queue_wait`, which
 * drained node's request; every other call was handed on to doors that waited for a body that had gone,
 * so `tools/list` and `queue_status` were never answered and every agent's queue tools hung.
 */

let server: Server
let base = ''

/* This module's own queue folder (a scratch one, `setup.ts`), held as the live tests hold it, so the stream
   this test opens leaves the queue's feed as the next test file finds it. */
let held: Queue | null = null

beforeAll(async () => {
  held = new Queue({ dir: DIR, capacity: () => ({ most: 4, idleAbove: 30, waitMs: 600_000 }), busy: () => ({ load: 0, idle: null, pressure: null }), ...toldOf(() => held) })
  useQueue(held)
  /* The two handlers in the order Vite mounts them (`vite.config.ts`): the queue's door, then the doors. */
  const chain: DoorHandler[] = [
    beforeHandler(QUEUE_DOOR),
    doorsHandler({ manifest: MANIFEST, answer, stream, build: BUILD, page: { title: 'Queue', ticket: TICKET }, ours: isOurs }),
  ]
  server = createServer((request, response) => {
    let at = 0
    const next = (error?: unknown) => {
      const handler = chain[at++]
      if (error || !handler) {
        response.statusCode = error ? 500 : 404
        return response.end()
      }
      handler(request as never, response as never, next)
    }
    next()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  stopWatching()
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
  held?.stop()
  useQueue(null)
})

/** Within `ms`, or a failure that says it hung. (The test preload's document replaces `AbortSignal`, which Bun's fetch refuses.) */
function within<T>(done: Promise<T>, ms = 1000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const hung = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`no answer within ${ms} ms`)), ms)))
  return Promise.race([done, hung]).finally(() => clearTimeout(timer))
}

/** POST to /mcp as a program does, giving up after 1 s. */
const post = (body: string) => within(fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body }))

/** One JSON-RPC call to /mcp, its answer and how long it took. */
async function call(body: unknown) {
  const started = performance.now()
  const got = await post(JSON.stringify(body))
  const json = (await within(got.json())) as { id: number; result: Record<string, unknown> }
  return { status: got.status, json, took: performance.now() - started }
}

describe('the MCP door on the dev server, with a runs stream and the sampler open', () => {
  test('tools/list and queue_status each answer within 1 s', async () => {
    /* A page following the queue: the server's runs stream opens, and with it the sampler. Opened on the
       stream itself rather than over a socket, so that it is closed for certain when the test ends. */
    const heard: unknown[] = []
    const opened = stream('GET', RUNS_EVENTS, new URLSearchParams(), (event) => heard.push(event), null)
    if (!opened || !('close' in opened)) throw new Error('the runs stream did not open')
    try {
      expect(sampling()).toBe(true)
      const list = await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      expect(list.status).toBe(200)
      expect((list.json.result.tools as { name: string }[]).map((one) => one.name)).toContain('queue_status')
      expect(list.took).toBeLessThan(1000)

      const status = await call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'queue_status', arguments: {} } })
      expect(status.status).toBe(200)
      expect(status.json.id).toBe(2)
      expect(JSON.stringify(status.json.result)).toContain('This computer')
      expect(status.took).toBeLessThan(1000)
      expect(heard.length).toBeGreaterThan(0)
    } finally {
      opened.close()
    }
    expect(sampling()).toBe(false)
  })

  test('initialize still says the tools can change; a notification is accepted; a bad body is refused, never left hanging', async () => {
    const init = await call({ jsonrpc: '2.0', id: 3, method: 'initialize', params: {} })
    expect((init.json.result.capabilities as { tools: { listChanged?: boolean } }).tools.listChanged).toBe(true)
    const note = await post(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
    expect(note.status).toBe(202)
    const bad = await post('not json')
    expect(bad.status).toBe(400)
  })
})
