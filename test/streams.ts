import type { Api, Following, Point } from '../src/wire/api.ts'

/**
 * The page's two streams, played as the server plays them. The queue stream pushes the whole queue as
 * it opens — here, what the test's own `runs` answers — and the CPU chart's points (`points`); a test
 * pushes again with `tell` (the queue as `runs` now answers it) and `point` (one new look). The output
 * stream says so once as it opens, and again with `tellOutput`. What is open is in `open`; a stopped one
 * is taken out.
 */
export function streams(points: Point[] = []) {
  const open = { runs: [] as Following[], output: new Map<string, Array<() => void>>() }
  const take = <T,>(list: T[], one: T) => () => void list.splice(list.indexOf(one), 1)
  let source: Pick<Api, 'runs'> | null = null
  const push = (on: Following) => void source?.runs().then(on.overview, on.failed)
  const api: Pick<Api, 'follow' | 'outputChanges'> = {
    follow(this: Pick<Api, 'runs'>, on) {
      source = this
      open.runs.push(on)
      push(on)
      on.points(points)
      return take(open.runs, on)
    },
    outputChanges: (id, onChange) => {
      const list = open.output.get(id) ?? []
      open.output.set(id, list)
      list.push(onChange)
      onChange()
      return take(list, onChange)
    },
  }
  return {
    api,
    open,
    tell: () => [...open.runs].forEach(push),
    point: (one: Point) => [...open.runs].forEach((on) => on.point(one)),
    tellOutput: (id: string) => [...(open.output.get(id) ?? [])].forEach((one) => one()),
  }
}

/** One look at a 12-core computer, `idle` percent of it idle, every core as busy as the whole. */
export const aPoint = (idle = 62, over: Partial<Point> = {}): Point => ({ at: 60_000, span: 2_000, load: 3.2, idle, pressure: 'normal', cores: Array.from({ length: 12 }, () => Math.round(100 - idle)), ...over })
