import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { Glance } from '../src/components/glance.tsx'
import { footerItems } from '../src/footer.ts'
import { CHART_HINTS, computerSaid, cpuTip, wholeSaid } from '../src/glance.ts'
import { Screen, SETTINGS_WHERE } from '../src/app.tsx'
import { settingsFor } from '../queue/fields.ts'
import { IDLE_KEY, idleLimitSaid, loadText, MOST_KEY } from '../queue/load.ts'
import type { Point } from '../queue/busy.ts'
import { aRun } from './inbox.test.ts'
import { capacityOf, migrateValues, readValues, SETTINGS, valuesOf, writeValue } from '../queue/settings.ts'
import type { Api, Machine } from '../src/wire/api.ts'
import type { Host } from '../src/wire/use-kehikot.ts'
import { streams } from './streams.ts'

/*
 * One CPU rule everywhere (a share of the computer kept free, and each run's own cores on top), the load
 * said as a number only, and pressing a chart opens the setting it is about (`settings.open`, protocol 2.90.0).
 */

afterEach(cleanup)

const scratch = () => mkdtempSync(join(tmpdir(), 'queue-load-'))
const machine: Machine = { cores: 8, most: 2, idleAbove: 30, waitMinutes: 10 }
/** An 8-core computer, `idle` percent of it idle. */
const look = (at: number, idle: number, load = 6.25): Point => ({ at, span: 2_000, load, idle, pressure: 'normal', cores: [100, 100, 100, 100, 90, 90, 80, 80].map((one) => Math.round(one * (1 - idle / 100) / 0.85)).map((one) => Math.min(100, one)) })
const points = [look(0, 60), look(60_000, 20)]
const waiting = [aRun({ id: 'w1', state: 'queued', startedAt: null, finishedAt: null, exit: null, position: 1 })]

describe('the CPU rule', () => {
  test('the setting is a share kept free, 0 is Queue deciding, and says what it holds on', () => {
    const field = settingsFor(8).find((one) => one.key === IDLE_KEY)!
    expect(field).toMatchObject({ label: 'Keep free for you (% of the CPU)', type: 'number', default: 0 })
    expect(field.description).toContain('8 cores')
    expect(field.description).toContain('0 lets Queue decide: 15%')
    expect(field.description).toContain('its own cores are free on top of it')
    expect(field.description).toContain('memory pressure')
    expect(field.description).toContain('Whole computer chart')
    expect(SETTINGS.some((one) => one.key === 'load' || one.key === 'load_above')).toBe(false)
  })

  test('a value the person set carries over unchanged as the share kept free; 0 or nothing is 15', () => {
    expect(capacityOf({ [IDLE_KEY]: 20 }, 8).idleAbove).toBe(20)
    expect(capacityOf({ [IDLE_KEY]: 0 }, 8).idleAbove).toBe(15)
    expect(capacityOf({}, 12).idleAbove).toBe(15)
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
    expect(idleLimitSaid(30)).toBe('Keep 30% of the computer free; a run starts while its own cores are free on top of that')
    const now = points.at(-1)!
    expect(wholeSaid(now)).toBe('80%')
    expect(computerSaid(machine, points, '0 cores free, needs 2')).toBe(
      'Whole computer: 80% busy, 6.4 of 8 cores busy, measured every 2 s while this page is open. Busiest core: 1 at 94%. '
        + 'Keep 30% of the computer free; a run starts while its own cores are free on top of that (2.4 of 8 cores). The next run waits: 0 cores free, needs 2. '
        + 'Over the last 1 min it went from 40% to 80% busy.',
    )
    expect(cpuTip(now)).toEqual({ value: '80% · 6.4 of 8 cores', detail: 'Busiest core 1: 94%', note: expect.stringContaining('over 2 s') })
    const meter = footerItems({ runs: waiting, machine, points, trouble: null }).find((one) => one.id === 'load')!
    expect(meter).toMatchObject({ label: 'CPU', text: '80% · 6.4/8 held', level: 'critical' })
  })

  test('a high load with an idle CPU holds nothing, and says the load as a number', () => {
    const calm = [look(0, 62, 21)]
    expect(computerSaid(machine, calm, null)).not.toContain('waits')
    expect(footerItems({ runs: waiting, machine, points: calm, trouble: null }).find((one) => one.id === 'load')).toMatchObject({ text: '38% · 3/8', level: 'normal' })
  })
})

describe('pressing a chart opens its setting', () => {
  test('CPU opens the CPU limit, Waiting opens runs at once; each says so', () => {
    const opened: string[] = []
    render(<Glance runs={[]} machine={machine} points={points} now={120_000} width={400} onOpen={(key) => opened.push(key)} />)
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
    render(<Glance runs={[]} machine={machine} points={points} now={120_000} width={400} />)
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
    /* Besides the page's own Space runs read (test/space-runs.test.tsx), the press asks one thing. */
    expect(asked.filter(([method]) => method !== 'spaces.runs')).toEqual([['settings.open', { key: IDLE_KEY }]])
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
