import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { Glance } from '../src/components/glance.tsx'
import { footerItems } from '../src/footer.ts'
import { CHART_HINTS, cpuAgainst, cpuTip, strainSaid } from '../src/glance.ts'
import { Screen, SETTINGS_WHERE } from '../src/app.tsx'
import { settingsFor } from '../queue/fields.ts'
import { IDLE_KEY, idleLimitSaid, loadText, MOST_KEY } from '../queue/load.ts'
import { capacityOf, migrateValues, readValues, SETTINGS, valuesOf, writeValue } from '../queue/settings.ts'
import type { Api, Machine } from '../src/wire/api.ts'
import type { Host } from '../src/wire/use-kehikot.ts'
import { streams } from './streams.ts'

/*
 * One CPU limit everywhere (percent idle, said as percent busy where a chart draws it), the load said
 * as a number only, and pressing a chart opens the setting it is about (`settings.open`, protocol 2.90.0).
 */

afterEach(cleanup)

const scratch = () => mkdtempSync(join(tmpdir(), 'queue-load-'))
const machine: Machine = { cores: 8, load: 6.25, idle: 20, pressure: 'normal', most: 2, idleAbove: 30, waitMinutes: 10, samples: [{ at: 0, load: 1.5, cpu: 40 }, { at: 60_000, load: 6.25, cpu: 80 }] }

describe('the CPU limit', () => {
  test('the setting is percent idle, 0 is Queue deciding, and says what it holds on', () => {
    const field = settingsFor(8).find((one) => one.key === IDLE_KEY)!
    expect(field).toMatchObject({ label: 'Start new runs while CPU idle is at least (%)', type: 'number', default: 0 })
    expect(field.description).toContain('8 cores')
    expect(field.description).toContain('0 lets Queue decide: 30%')
    expect(field.description).toContain('memory pressure')
    expect(field.description).toContain('CPU chart')
    expect(SETTINGS.some((one) => one.key === 'load' || one.key === 'load_above')).toBe(false)
  })

  test('a set limit is the chart\'s limit, unchanged; 0 or nothing is 30', () => {
    expect(capacityOf({ [IDLE_KEY]: 20 }, 8).idleAbove).toBe(20)
    expect(capacityOf({ [IDLE_KEY]: 0 }, 8).idleAbove).toBe(30)
    expect(capacityOf({}, 12).idleAbove).toBe(30)
  })

  test('written and refused in the same unit; the old load keys are no setting', () => {
    const dir = scratch()
    expect(writeValue(dir, IDLE_KEY, 20)).toBeNull()
    expect(capacityOf(readValues(dir), 8).idleAbove).toBe(20)
    expect(writeValue(dir, IDLE_KEY, -1)).toContain('a percent from 0 to 95')
    expect(writeValue(dir, IDLE_KEY, 100)).toContain('a percent from 0 to 95')
    expect(writeValue(dir, 'load', 0.75)).toBe('There is no such setting.')
    expect(writeValue(dir, 'load_above', 9)).toBe('There is no such setting.')
  })

  test('the old load limit, per core or the load itself, is dropped once', () => {
    const dir = scratch()
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ load: 0.75, load_above: 9, most: 3 }))
    expect(migrateValues(dir)).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).toEqual({ most: 3 })
    expect(migrateValues(dir)).toBe(false)
  })

  test('the values are answered from memory, and a change is seen at once', () => {
    const dir = scratch()
    expect(valuesOf(dir)).toEqual({})
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ most: 9 }))
    expect(valuesOf(dir)).toEqual({}) /* by hand: read at the next start */
    expect(writeValue(dir, 'most', 4)).toBeNull()
    expect(valuesOf(dir)).toEqual({ most: 4 })
  })

  test('the chart, its tooltip, the tile, the footer and the setting say the same numbers', () => {
    expect(loadText(9)).toBe('9')
    expect(loadText(6.25)).toBe('6.3')
    expect(cpuAgainst(machine)).toBe('80% / 70%')
    expect(idleLimitSaid(30)).toBe('Pause new runs when the CPU is more than 70% busy')
    expect(strainSaid(machine, [])).toBe('CPU 80% busy · load 6.3 · memory pressure normal. Pause new runs when the CPU is more than 70% busy; new runs are held: CPU 80% busy.')
    expect(cpuTip({ at: 0, load: 5, cpu: 50 }, machine).detail).toBe('Paused above 70%')
    const meter = footerItems({ runs: [], machine, trouble: null }).find((one) => one.id === 'load')!
    expect(meter).toMatchObject({ label: 'CPU', text: '80% / 70% held', level: 'critical' })
  })

  test('a high load with an idle CPU holds nothing, and says the load as a number', () => {
    const calm = { ...machine, load: 21, idle: 62 }
    expect(strainSaid(calm, [])).toBe('CPU 38% busy · load 21 · memory pressure normal. Pause new runs when the CPU is more than 70% busy.')
    expect(footerItems({ runs: [], machine: calm, trouble: null }).find((one) => one.id === 'load')).toMatchObject({ text: '38% / 70%', level: 'normal' })
  })
})

describe('pressing a chart opens its setting', () => {
  test('CPU opens the CPU limit, Waiting opens runs at once; each says so', () => {
    const opened: string[] = []
    render(<Glance runs={[]} machine={machine} now={120_000} width={400} onOpen={(key) => opened.push(key)} />)
    const load = screen.getByTestId('tile-load-plot').firstElementChild as HTMLElement
    const waiting = screen.getByTestId('tile-queue-plot').firstElementChild as HTMLElement
    expect(load.className).toContain('cursor-pointer')
    expect(load.getAttribute('aria-label')).toContain(CHART_HINTS.cpu)
    expect(waiting.getAttribute('aria-label')).toContain(CHART_HINTS.queue)
    fireEvent.click(load)
    fireEvent.click(waiting)
    fireEvent.keyDown(load, { key: 'Enter' })
    expect(opened).toEqual([IDLE_KEY, MOST_KEY, IDLE_KEY])
  })

  test('without a way to open, a chart is not pressable', () => {
    render(<Glance runs={[]} machine={machine} now={120_000} width={400} />)
    const load = screen.getByTestId('tile-load-plot').firstElementChild as HTMLElement
    expect(load.className).not.toContain('cursor-pointer')
    expect(load.getAttribute('aria-label')).not.toContain(CHART_HINTS.cpu)
  })

  const host = (request: Host['request']): Host => ({
    where: 'hosted',
    project: 'p',
    projectPath: '/p',
    projectId: null,
    epic: 'queue',
    parts: [],
    theme: 'light',
    header: () => {},
    activity: () => {},
    request,
    picked: [],
  })
  const api: Api = { ...streams().api, runs: async () => ({ runs: [], machine }), output: async () => ({ text: '', next: 0, size: 0 }), cancel: async () => ({ runs: [], machine }), move: async () => ({ runs: [], machine }), release: async () => ({ runs: [], machine }) }
  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))))

  test('the page asks the host for settings.open with the key', async () => {
    const asked: Array<[string, unknown]> = []
    render(<Screen host={host(async (method, params) => (asked.push([method, params]), { outcome: 'opened', why: '' }))} api={api} box={{ width: 400, height: 700 }} />)
    await settle()
    fireEvent.click(screen.getByTestId('tile-load-plot').firstElementChild as HTMLElement)
    await settle()
    expect(asked).toEqual([['settings.open', { key: IDLE_KEY }]])
    expect(screen.queryByTestId('jump-said')).toBeNull()
  })

  test('a host that cannot open them: the page says where they are', async () => {
    render(<Screen host={host(async () => Promise.reject(new Error('unknown-method')))} api={api} box={{ width: 400, height: 700 }} />)
    await settle()
    fireEvent.click(screen.getByTestId('tile-queue-plot').firstElementChild as HTMLElement)
    await settle()
    expect(screen.getByTestId('jump-said').textContent).toBe(SETTINGS_WHERE)
  })
})
