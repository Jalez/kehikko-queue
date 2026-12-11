import { describe, expect, test } from 'bun:test'

import { parseLease, portsEnv } from '../bin/kehikot-queue.ts'
import { leasesSaid, portsSaid } from '../src/app.tsx'

/** The CLI's --ports and --person, and how the page shows a lease's ports and the person's own (Jalez/kehikko#779). */
describe('lease dev --ports and --person', () => {
  test('read, and checked', () => {
    const pass = 'P'.repeat(32)
    const parsed = parseLease(['dev', '--ports', '3', '--person', pass, '--', 'sh', '-c', 'x'])
    expect(parsed).toMatchObject({ ports: 3, person: pass, argv: ['sh', '-c', 'x'] })
    expect(parseLease(['dev', '--person', '--', 'x'])).toBe('--person takes the pass Kehikot gave for your own press: --person <pass>. A flag alone proves nothing.')
    expect(parseLease(['dev', '--ports', '9', '--', 'x'])).toBe('--ports is how many ports the one lease holds, 1 to 8: --ports 3.')
    expect(typeof parseLease(['dev', '--', 'x'])).toBe('object')
  })

  test('a command is told every port', () => {
    expect(portsEnv([5280, 5282])).toEqual({ PORT: '5280', PORTS: '5280 5282', PORT_1: '5280', PORT_2: '5282' })
  })
})

describe('how the page says them', () => {
  test('the agents’ leases against their limit, the person’s own beside it', () => {
    expect(leasesSaid([{ person: false }], 1)).toBe('Dev servers (1 of 1)')
    expect(leasesSaid([{ person: true }, { person: false }], 1)).toBe('Dev servers (1 of 1, and 1 of yours)')
    expect(leasesSaid([{ person: true }], null)).toBe('Dev servers (0, and 1 of yours)')
  })

  test('ports short: one, a row, or each', () => {
    expect(portsSaid({ port: 5280 })).toBe(':5280')
    expect(portsSaid({ port: 5280, ports: [5280, 5281, 5282] })).toBe(':5280–5282')
    expect(portsSaid({ port: 5280, ports: [5280, 5283] })).toBe(':5280, :5283')
  })
})

describe('a person’s lease is proven, never claimed (Jalez/kehikko#779)', () => {
  const { mkdtempSync, rmSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  const TOKEN = 'A'.repeat(43)

  async function lease(body: Record<string, unknown>, vouch: (pass: string) => Promise<{ person: boolean } | null>) {
    const { beforeInfo } = await import('kehikot-module-protocol/serve')
    const { cliDoor, TOKEN_HEADER } = await import('../queue/cli-door.ts')
    const { Leases } = await import('../queue/leases.ts')
    const dir = mkdtempSync(join(tmpdir(), 'queue-person-'))
    const leases = new Leases({ dir, most: () => 1, free: async () => true })
    const request = new Request('http://127.0.0.1:8110/api/queue/lease', {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify({ argv: ['sh', '-c', 'sleep 30 & wait'], cwd: tmpdir(), env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, label: 'Try #9', ports: 3, ...body }),
    })
    const door = cliDoor({ queue: () => ({}) as never, token: () => TOKEN, leases: () => leases, vouchPress: vouch })
    const response = (await door(request, beforeInfo(request))) as Response
    const answer = (await response.json()) as { ok?: boolean; error?: string }
    const held = leases.running()
    leases.stopAll('test done')
    rmSync(dir, { recursive: true, force: true })
    return { status: response.status, answer, held }
  }

  test('a forged --person (no pass, or one the host does not vouch for) is refused in words, and nothing is leased', async () => {
    const { PERSON_REFUSED } = await import('../queue/cli-door.ts')
    const asked: string[] = []
    const forged = await lease({ person: true, personPass: 'F'.repeat(32) }, async (pass) => (asked.push(pass), { person: false }))
    expect(forged.status).toBe(403)
    expect(forged.answer.error).toBe(PERSON_REFUSED)
    expect(forged.held).toEqual([])
    expect(asked).toEqual(['F'.repeat(32)])
    const bare = await lease({ person: true }, async () => ({ person: true }))
    expect(bare.status).toBe(403)
    expect(bare.held).toEqual([])
    const noHost = await lease({ person: true, personPass: 'G'.repeat(32) }, async () => null)
    expect(noHost.status).toBe(403)
  })

  test('a pass the host vouches for makes the lease the person’s', async () => {
    const proven = await lease({ person: true, personPass: 'P'.repeat(32) }, async () => ({ person: true }))
    expect(proven.answer.ok).toBe(true)
    expect(proven.held[0]!.person).toBe(true)
    expect(proven.held[0]!.ports).toHaveLength(3)
  })
})
