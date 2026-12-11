import { describe, expect, test } from 'bun:test'

import { parseLease, portsEnv } from '../bin/kehikot-queue.ts'
import { leasesSaid, portsSaid } from '../src/app.tsx'

/** The CLI's --ports and --person, and how the page shows a lease's ports and the person's own (Jalez/kehikko#779). */
describe('lease dev --ports and --person', () => {
  test('read, and checked', () => {
    const parsed = parseLease(['dev', '--ports', '3', '--person', '--', 'sh', '-c', 'x'])
    expect(parsed).toMatchObject({ ports: 3, person: true, argv: ['sh', '-c', 'x'] })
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
