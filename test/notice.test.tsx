import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { Glance } from '../src/components/glance.tsx'
import { NOTICE_SIZE } from '../src/components/notice-mark.tsx'
import { holdNotice } from '../src/glance.ts'
import { resetTips } from '../src/lib/one-tip.ts'
import { heldBy, type Point } from '../queue/busy.ts'
import type { RunView } from '../queue/queue.ts'
import { aPoint } from './streams.ts'
import { aRun } from './inbox.test.ts'

/*
 * Why a run is held is an icon on the Whole computer chart's title row, its sentence in the tooltip: never a line that
 * pushes the chart down. The page's layout is the same with and without it — the slot is kept, the tooltip lies over.
 */

const machine = { cores: 12, most: 2, idleAbove: 15, waitMinutes: 10 }
const waiting = aRun({ id: 'w', state: 'queued', kind: 'e2e', position: 1 })
const running = aRun({ id: 'r', state: 'running' })
const calm = [aPoint(70, { at: 58_000 }), aPoint(70)]

/** The notices of that kind, each with what the old line under the title said (`heldBy`) and how grave it is. */
const CASES: Array<{ name: string; points: Point[]; runs: RunView[]; level: 'warn' | 'critical' }> = [
  { name: 'load high (too few free cores)', points: [aPoint(40, { at: 58_000 }), aPoint(5)], runs: [waiting], level: 'warn' },
  { name: 'memory pressure high', points: [aPoint(70, { at: 58_000 }), aPoint(70, { pressure: 'warn' })], runs: [waiting, running], level: 'warn' },
  { name: 'memory pressure critical', points: [aPoint(70, { at: 58_000 }), aPoint(70, { pressure: 'critical' })], runs: [waiting], level: 'critical' },
]

/** The old notice's text, as the line under the title said it. */
const oldText = (one: (typeof CASES)[number]) => heldBy(one.points.at(-1)!, machine.idleAbove, one.runs.filter((r) => r.state === 'running').length, machine.most, 2)!

/**
 * Every box of the tile that decides where a line sits, as the layout reads it: each element's tag, classes and
 * inline style, in order, the notice's slot standing as its own box (its size only). Happy DOM draws no layout, so
 * the same tree with the same classes and sizes is the same layout; the real browser measures it in visual/shoot.mjs.
 */
function boxes(tile: HTMLElement): string[] {
  const out: string[] = []
  const walk = (el: Element) => {
    const html = el as HTMLElement
    if (html.dataset?.testid?.endsWith('-notice')) {
      out.push(`notice ${html.style.width} ${html.style.height} ${html.className.includes('shrink-0')}`)
      return
    }
    if (html.dataset?.testid?.endsWith('-plot')) {
      out.push(`plot ${html.style.height} ${html.style.marginInline}`)
      return
    }
    out.push(`${el.tagName} ${el.getAttribute('class') ?? ''} ${el.getAttribute('style') ?? ''}`)
    for (const child of el.children) walk(child)
  }
  walk(tile)
  return out
}

beforeEach(resetTips)
afterEach(cleanup)

describe('a held run is an icon on the chart\'s title row, never a line', () => {
  for (const width of [356, 256, 176]) {
    for (const one of CASES) {
      test(`${one.name}, ${width} px wide: the same boxes with and without it; the tooltip says the old line`, () => {
        const without = render(<Glance runs={[]} machine={machine} points={calm} now={60_000} width={width} />)
        const before = boxes(screen.getByTestId('tile-load'))
        const subBefore = screen.getByTestId('tile-load-sub').textContent
        without.unmount()

        render(<Glance runs={one.runs} machine={machine} points={one.points} now={60_000} width={width} />)
        const tile = screen.getByTestId('tile-load')
        expect(boxes(tile)).toEqual(before)
        /* The line under the title is the computer's own, as without a notice: the reason is not in it. */
        const sub = screen.getByTestId('tile-load-sub')
        expect(sub.textContent).not.toContain(oldText(one))
        expect(sub.className).toContain('truncate')
        expect(sub.textContent?.replace(/^[\d.]+ of 12 cores busy/, '')).toBe(subBefore!.replace(/^[\d.]+ of 12 cores busy/, ''))

        /* The icon sits on the title row, at the end of the title, in a slot of its own size. */
        const head = screen.getByTestId('tile-load-head')
        const slot = screen.getByTestId('tile-load-notice')
        expect(head.contains(slot)).toBe(true)
        expect(slot.previousElementSibling?.tagName).toBe('H2')
        expect(slot.style.width).toBe(`${NOTICE_SIZE}px`)
        expect(slot.getAttribute('data-level')).toBe(one.level)

        /* Its name and its tooltip are the old line's text, word for word. */
        const button = screen.getByRole('button', { name: `${one.level === 'critical' ? 'Critical' : 'Warning'}: ${oldText(one)}` })
        expect(screen.queryByTestId('tile-load-notice-tip')).toBeNull()
        fireEvent.focus(button)
        const tip = screen.getByTestId('tile-load-notice-tip')
        expect(tip.textContent).toBe(oldText(one))
        expect(tip.getAttribute('role')).toBe('tooltip')
        expect(button.getAttribute('aria-describedby')).toBe(tip.id)
        /* It lies over what is under it: placed absolutely, so it moves nothing. */
        expect(tip.className).toContain('absolute')
        fireEvent.keyDown(button, { key: 'Escape' })
        expect(screen.queryByTestId('tile-load-notice-tip')).toBeNull()
      })
    }
  }

  test('a press opens it and a second press closes it, for a finger and a mouse alike', () => {
    render(<Glance runs={CASES[0]!.runs} machine={machine} points={CASES[0]!.points} now={60_000} width={176} />)
    const button = screen.getByRole('button', { name: /^Warning: / })
    fireEvent.click(button)
    expect(screen.getByTestId('tile-load-notice-tip').textContent).toBe(oldText(CASES[0]!))
    fireEvent.click(button)
    expect(screen.queryByTestId('tile-load-notice-tip')).toBeNull()
  })

  test('severity by the icon\'s shape and colour, never colour alone: a triangle warns, an octagon is critical', () => {
    for (const one of CASES) {
      const shown = render(<Glance runs={one.runs} machine={machine} points={one.points} now={60_000} width={256} />)
      const svg = screen.getByTestId('tile-load-notice').querySelector('svg')!
      expect(svg.getAttribute('class')).toContain(one.level === 'critical' ? 'octagon-alert' : 'triangle-alert')
      expect(screen.getByRole('button', { name: /^(Warning|Critical): / }).className).toContain(one.level === 'critical' ? 'text-destructive' : 'text-amber-600')
      shown.unmount()
    }
  })

  test('nothing held: an empty slot, hidden from a screen reader, nothing to press', () => {
    render(<Glance runs={[]} machine={machine} points={calm} now={60_000} width={256} />)
    const slot = screen.getByTestId('tile-load-notice')
    expect(slot.getAttribute('aria-hidden')).toBe('true')
    expect(slot.children).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /^(Warning|Critical): / })).toBeNull()
  })

  test('the notice\'s level: critical only at critical memory pressure', () => {
    for (const one of CASES) expect(holdNotice(machine, one.points.at(-1)!, one.runs)).toEqual({ text: oldText(one), level: one.level })
    expect(holdNotice(machine, calm.at(-1)!, [])).toBeNull()
  })
})
