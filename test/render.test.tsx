import { afterEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { Screen } from '../src/app.tsx'
import { aPoint, streams } from './streams.ts'
import { forgetHeld, heard, type Api, type Following, type Overview, type Pushed } from '../src/wire/api.ts'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Host } from '../src/wire/use-kehikot.ts'
import { aRun } from './inbox.test.ts'

afterEach(cleanup)

const host = (over: Partial<Host> = {}): Host => ({
  where: 'hosted',
  project: 'p',
  projectPath: '/p',
  projectId: null,
  epic: 'queue',
  parts: [],
  theme: 'light',
  header: () => {},
  activity: () => {},
  request: async () => ({}),
  picked: [],
  ...over,
})

const machine = { cores: 12, most: 2, idleAbove: 30, waitMinutes: 10 }

function fakeApi(runs: Overview['runs']) {
  const said: string[] = []
  const api: Api = {
    ...streams([aPoint(62)]).api,
    runs: async () => ({ runs, machine }),
    output: async (id) => ({ text: `output of ${id}\n<b>not markup</b>`, next: 10, size: 10 }),
    cancel: async (id) => {
      said.push(`cancel ${id}`)
      return { runs, machine }
    },
    move: async (id, to) => {
      said.push(`move ${id} ${to}`)
      return { runs, machine }
    },
    release: async (id) => {
      said.push(`release ${id}`)
      return { runs, machine }
    },
  }
  return { api, said }
}

const settle = () => act(async () => {
  await new Promise((done) => setTimeout(done, 20))
})

describe('the Queue page', () => {
  test('says ready once the queue is drawn, hidden or not, and marks the scroller the kept view reads (protocol 2.70.0)', async () => {
    let readied = 0
    let answer: (overview: Overview) => void = () => {}
    const api: Api = { ...fakeApi([]).api, runs: () => new Promise((done) => (answer = done)) }
    render(<Screen host={host({ visible: false, ready: () => void readied++ })} api={api} now={() => 5000} />)
    await settle()
    expect(readied).toBe(0)
    await act(async () => answer({ runs: [aRun({ id: 'p1', state: 'passed', exit: 0 })], machine }))
    await settle()
    expect(readied).toBe(1)
    expect(document.querySelector('main[data-kehikot-scroll]')).not.toBeNull()
  })

  test('says ready when the queue could not be read, too', async () => {
    let readied = 0
    const api: Api = { ...fakeApi([]).api, runs: async () => Promise.reject(new Error('Queue did not answer.')) }
    render(<Screen host={host({ ready: () => void readied++ })} api={api} now={() => 5000} />)
    await settle()
    expect(readied).toBe(1)
  })

  test('lists waiting, running and finished runs with where each came from; its output is in a drawer, not inline', async () => {
    const runs = [
      aRun({ id: 'w1', state: 'queued', startedAt: null, finishedAt: null, exit: null, waiting: 'Next: waiting for one of the 2 running to finish (2 at once).', position: 1 }),
      aRun({ id: 'u1', state: 'running', finishedAt: null, exit: null, label: 'unit' }),
      aRun({ id: 'f1', state: 'failed', label: '<script>x</script>' }),
      aRun({ id: 'p1', state: 'passed', exit: 0, label: 'lint' }),
    ]
    const { api } = fakeApi(runs)
    render(<Screen host={host()} api={api} now={() => 5000} />)
    await settle()
    expect(screen.getByRole('region', { name: 'Waiting' }).textContent).toContain('Next: waiting for one of the 2 running')
    expect(screen.getByRole('region', { name: 'Running' }).textContent).toContain('unit')
    const finished = screen.getByRole('region', { name: 'Finished' })
    expect(finished.textContent).toContain('Failed (exit 3)')
    expect(finished.textContent).toContain('Passed')
    expect(finished.textContent).toContain('From pre-push hook, in /p · epic queue · for !3907')
    /* The label is text, never markup. */
    expect(document.querySelector('script')).toBeNull()
    expect(finished.textContent).toContain('<script>x</script>')
    /* No output is open inline, whatever the state: each row has an Output button and the drawer is closed. */
    expect(screen.queryAllByTestId('output')).toHaveLength(0)
    expect(screen.getAllByRole('button', { name: /^Output of / })).toHaveLength(3)
    expect(screen.getByTestId('machine').textContent).toContain('4.6 of 12 cores busy (38%) · load 3.2 · memory pressure normal · at most 2 at once')
  })

  test('finished: the latest ten, failing ones first among them; the rest folded into one line that unfolds on a press', async () => {
    /* f0 is the newest. f3 and f11 failed; f11 is older than the latest ten. */
    const runs = Array.from({ length: 14 }, (_, i) =>
      aRun({ id: `f${i}`, label: `run ${i}`, state: i === 3 || i === 11 ? 'failed' : 'passed', exit: i === 3 || i === 11 ? 1 : 0, finishedAt: 100_000 - i * 1000 }),
    )
    const { api } = fakeApi(runs)
    render(<Screen host={host()} api={api} now={() => 200_000} />)
    await settle()
    const finished = screen.getByRole('region', { name: 'Finished' })
    expect(finished.textContent).toContain('Finished (14)')
    const listed = () => [...finished.querySelectorAll('li')].map((li) => li.textContent ?? '').map((text) => /run \d+/.exec(text)![0])
    expect(listed()).toEqual(['run 3', 'run 0', 'run 1', 'run 2', 'run 4', 'run 5', 'run 6', 'run 7', 'run 8', 'run 9'])
    const older = screen.getByTestId('older')
    expect(older.textContent).toBe('and 4 older')
    expect(older.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(older)
    expect(listed()).toHaveLength(14)
    expect(listed().slice(10)).toEqual(['run 10', 'run 11', 'run 12', 'run 13'])
    fireEvent.click(screen.getByTestId('older'))
    expect(listed()).toHaveLength(10)
  })

  test('ten finished or fewer: nothing folds', async () => {
    const { api } = fakeApi(Array.from({ length: 10 }, (_, i) => aRun({ id: `f${i}`, label: `run ${i}`, state: 'passed', exit: 0, finishedAt: 100_000 - i })))
    render(<Screen host={host()} api={api} now={() => 200_000} />)
    await settle()
    expect(screen.queryByTestId('older')).toBeNull()
    expect(screen.getByRole('region', { name: 'Finished' }).querySelectorAll('li')).toHaveLength(10)
  })

  test('the person cancels and reorders', async () => {
    const runs = [
      aRun({ id: 'w1', label: 'first', state: 'queued', startedAt: null, finishedAt: null, exit: null, position: 1 }),
      aRun({ id: 'w2', label: 'second', state: 'queued', startedAt: null, finishedAt: null, exit: null, position: 2 }),
    ]
    const { api, said } = fakeApi(runs)
    render(<Screen host={host()} api={api} now={() => 5000} />)
    await settle()
    expect((screen.getByRole('button', { name: 'Move “first” up' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Move “second” to the top' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel “first”' }))
    await settle()
    expect(said).toEqual(['move w2 top', 'cancel w1'])
  })

  test('this project only, or every project', async () => {
    const runs = [aRun({ id: 'a', label: 'mine' }), aRun({ id: 'b', label: 'theirs', project: '/other' })]
    const { api } = fakeApi(runs)
    const here = render(<Screen host={host()} api={api} showing="here" now={() => 5000} />)
    await settle()
    expect(here.container.textContent).toContain('mine')
    expect(here.container.textContent).not.toContain('theirs')
    here.unmount()
    const all = render(<Screen host={host()} api={api} showing="all" now={() => 5000} />)
    await settle()
    expect(all.container.textContent).toContain('theirs')
  })

  test('reports every run of the last day to the Inbox quietly: a failure is done, never needing the person', async () => {
    const reported: unknown[] = []
    const { api } = fakeApi([aRun()])
    render(<Screen host={host({ activity: (items) => reported.push(items) })} api={api} now={() => 5000} />)
    await settle()
    expect(reported.at(-1)).toEqual([expect.objectContaining({ id: 'run:r1', state: 'done', priority: 'low' })])
  })
})

describe('the page is told, never asks on a clock', () => {
  test('the queue and a running run’s output are read as their streams open and on news, with no timer of the page’s own', async () => {
    const runs = [aRun({ id: 'u1', state: 'running', finishedAt: null, exit: null, label: 'unit' }), aRun({ id: 'w1', state: 'queued', startedAt: null, finishedAt: null, exit: null, position: 1 })]
    const told = streams()
    const reads = { runs: 0, output: [] as number[] }
    let size = 4
    const api: Api = {
      ...told.api,
      runs: async () => (reads.runs++, { runs, machine }),
      output: async (_id, from) => {
        reads.output.push(from)
        return { text: 'x'.repeat(Math.max(0, size - from)), next: size, size }
      },
      cancel: async () => ({ runs, machine }),
      move: async () => ({ runs, machine }),
      release: async () => ({ runs, machine }),
    }
    const realInterval = globalThis.setInterval
    let intervals = 0
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => (intervals++, realInterval(...args))) as typeof setInterval
    try {
      render(<Screen host={host()} api={api} now={() => 5000} />)
      await settle()
      expect(reads.runs).toBe(1)
      fireEvent.click(screen.getByRole('button', { name: 'Output of “unit”' }))
      await settle()
      expect(reads.output).toEqual([0])
      /* Longer than either old poll would have waited (1 s for the output, 2 s for a busy queue). */
      await act(async () => void (await new Promise((done) => setTimeout(done, 2100))))
      expect(reads.runs).toBe(1)
      expect(reads.output).toEqual([0])
      expect(intervals).toBe(0)

      /* The run's log grew: one read, from where the last one ended. */
      size = 10
      await act(async () => told.tellOutput('u1'))
      await settle()
      expect(reads.output).toEqual([0, 4])
      expect(screen.getByTestId('output').textContent).toBe('x'.repeat(10))

      /* The queue changed (queue_run, queue_cancel, a run finishing): one push (the test's stream builds it from `runs`). */
      await act(async () => told.tell())
      await settle()
      expect(reads.runs).toBe(2)
      expect(intervals).toBe(0)

      cleanup()
      expect(told.open.runs.length).toBe(0)
      expect(told.open.output.get('u1')?.length ?? 0).toBe(0)
    } finally {
      globalThis.setInterval = realInterval
    }
  })
})

describe('the stream carries the change: the page makes no timed requests', () => {
  test('the queue and the CPU are drawn from what the stream pushes; the page reads nothing, on news or on a clock', async () => {
    forgetHeld()
    const run = aRun({ id: 'u1', state: 'running', finishedAt: null, exit: null, label: 'unit' })
    const added = aRun({ id: 'w1', state: 'queued', startedAt: null, finishedAt: null, exit: null, position: 1, label: 'waits' })
    let on: Following | null = null
    const requests: string[] = []
    const asked = (what: string) => async () => (requests.push(what), { runs: [], machine })
    const api: Api = {
      follow: (following) => ((on = following), () => (on = null)),
      runs: asked('runs'),
      output: async () => (requests.push('output'), { text: '', next: 0, size: 0 }),
      outputChanges: () => () => {},
      cancel: asked('cancel'),
      move: asked('move'),
      release: asked('release'),
    }
    const push = (event: Pushed) => act(async () => heard(event, on!, api.runs))
    const realInterval = globalThis.setInterval
    let intervals = 0
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => (intervals++, realInterval(...args))) as typeof setInterval
    try {
      render(<Screen host={host()} api={api} now={() => 5000} box={{ width: 380, height: 700 }} />)
      await push({ feed: { token: 1, full: true, runs: [run], order: ['u1'], machine, leases: [] }, points: [aPoint(62, { at: 1000 })] })
      expect(screen.getByText('unit')).toBeTruthy()
      expect(screen.getByTestId('tile-load-value').textContent).toBe('38%')
      /* A change: only the new run travels, and the page draws it. A new look at the CPU: the number moves. */
      await push({ feed: { token: 2, full: false, runs: [added], gone: [], order: ['w1', 'u1'] } })
      await push({ point: aPoint(20, { at: 3000 }) })
      expect(screen.getByText('waits')).toBeTruthy()
      expect(screen.getByTestId('tile-load-value').textContent).toBe('80%')
      await act(async () => void (await new Promise((done) => setTimeout(done, 2100))))
      expect(requests).toEqual([])
      expect(intervals).toBe(0)
      /* Only a change that cannot be applied (a run it was never sent) makes the page read, once. */
      await push({ feed: { token: 3, full: false, runs: [], gone: [], order: ['zz', 'u1'] } })
      expect(requests).toEqual(['runs'])
    } finally {
      globalThis.setInterval = realInterval
      forgetHeld()
    }
  })

  test('no file of the page sets a timer to read the queue', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((one) => (one.isDirectory() ? files(join(dir, one.name)) : [join(dir, one.name)]))
    for (const file of files(join(import.meta.dir, '..', 'src')).filter((one) => /\.tsx?$/.test(one))) expect(readFileSync(file, 'utf8')).not.toMatch(/setInterval\(/)
  })
})

describe('opening a run', () => {
  test('opened from the Inbox: that run is highlighted, scrolled to and its output opened, and nothing is sent', async () => {
    const runs = [aRun({ id: 'f1', label: 'unit' }), aRun({ id: 'f2', label: 'other' })]
    const { api, said } = fakeApi(runs)
    const scrolled: string[] = []
    const real = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset.run ?? '')
    }
    try {
      const { rerender } = render(<Screen host={host()} api={api} now={() => 5000} openedItem={{ item: 'run:f2', n: 1 }} />)
      await settle()
      expect((document.querySelector('li[data-run="f2"]') as HTMLElement).dataset.focused).toBe('true')
      expect((document.querySelector('li[data-run="f1"]') as HTMLElement).dataset.focused).toBeUndefined()
      expect(scrolled).toEqual(['f2'])
      expect(screen.getByTestId('drawer').getAttribute('data-run')).toBe('f2')
      expect(said).toEqual([])
      /* The same open again is not handled twice; an item of a run that has gone is ignored. */
      rerender(<Screen host={host()} api={api} now={() => 5000} openedItem={{ item: 'run:f2', n: 1 }} />)
      rerender(<Screen host={host()} api={api} now={() => 5000} openedItem={{ item: 'run:gone', n: 2 }} />)
      await settle()
      expect(scrolled).toEqual(['f2'])
      expect(said).toEqual([])
    } finally {
      HTMLElement.prototype.scrollIntoView = real
    }
  })
})


describe('a queue out of reach is never drawn as zero (issue #47)', () => {
  const idle = { cores: 12, most: 2, idleAbove: 30, waitMinutes: 10 }

  test('the server stops answering after a read: the last numbers stay, greyed, with a sentence and their age', async () => {
    let t = 10 * 60_000
    let up = true
    const runs = [aRun({ id: 'u1', state: 'running', finishedAt: null, exit: null, label: 'unit' }), aRun({ id: 'u2', state: 'running', finishedAt: null, exit: null, label: 'lint' }), aRun({ id: 'w1', state: 'queued', startedAt: null, finishedAt: null, exit: null, position: 1 })]
    const s = streams()
    const api: Api = { ...fakeApi(runs).api, ...s.api, runs: async () => (up ? { runs, machine: idle } : Promise.reject(new Error('connect ECONNREFUSED'))) }
    render(<Screen host={host()} api={api} now={() => t} />)
    await settle()
    expect(screen.queryByTestId('unreachable')).toBeNull()
    expect(screen.getByTestId('numbers').getAttribute('data-stale')).toBeNull()
    expect(screen.getByTestId('tile-queue').textContent).toContain('1 waiting')
    up = false
    t += 12 * 60_000
    await act(async () => s.tell())
    await settle()
    const said = screen.getByTestId('unreachable').textContent!
    expect(said).toContain("Can't reach the Queue server: numbers unavailable.")
    expect(said).toContain('Last seen 12 min ago')
    expect(said).toContain('last known')
    /* Not zero: the last numbers are still there, marked as old. */
    expect(screen.getByTestId('numbers').getAttribute('data-stale')).toBe('true')
    expect(screen.getByTestId('tile-queue').textContent).toContain('1 waiting')
    expect(screen.getByTestId('tile-queue').textContent).not.toContain('none waiting')
    /* It reads again when the queue answers again. */
    up = true
    await act(async () => s.tell())
    await settle()
    expect(screen.queryByTestId('unreachable')).toBeNull()
  })

  test('an answer that is not the queue is not an empty queue', async () => {
    const { overview } = await import('../src/wire/api.ts')
    expect(() => overview({})).toThrow('not the queue')
    expect(() => overview({ runs: [] })).toThrow('not the queue')
    expect(overview({ runs: [], machine: idle }).runs).toEqual([])
    const api: Api = { ...fakeApi([]).api, runs: async () => overview({}) }
    render(<Screen host={host()} api={api} now={() => 5000} />)
    await settle()
    expect(screen.getByTestId('unreachable').textContent).toContain('numbers unavailable')
    expect(screen.queryByTestId('empty')).toBeNull()
    expect(screen.queryByTestId('glance')).toBeNull()
  })

  test('the host-drawn footer says it too, and carries no numbers', async () => {
    let footer: unknown[] = []
    const api: Api = { ...fakeApi([]).api, runs: async () => Promise.reject(new Error('connect ECONNREFUSED')) }
    render(<Screen host={host({ drawsFooter: true, footer: (items) => void (footer = items as unknown[]) })} api={api} now={() => 5000} />)
    await settle()
    expect(JSON.stringify(footer)).toContain("Can't reach the Queue server")
    expect((footer as { id: string }[]).map((one) => one.id)).toEqual(['trouble'])
  })
})

describe('a run that holds its slot doing nothing says so (issue #48)', () => {
  test('flagged on its row and its line, with the way out; a busy run says nothing', async () => {
    const runs = [
      aRun({ id: 'i1', state: 'running', finishedAt: null, exit: null, label: 'waits', idleSince: 5000 - 2 * 60_000 }),
      aRun({ id: 'b1', state: 'running', finishedAt: null, exit: null, label: 'works' }),
    ]
    render(<Screen host={host()} api={fakeApi(runs).api} now={() => 5000} />)
    await settle()
    const flagged = screen.getAllByTestId('idle')
    expect(flagged).toHaveLength(1)
    expect(flagged[0]!.textContent).toContain('Idle in its slot')
    expect(flagged[0]!.textContent).toContain('2 min')
    expect(flagged[0]!.textContent).toContain('the queue stops it')
    expect(screen.getByRole('region', { name: 'Running' }).querySelector('li[data-run="b1"]')!.textContent).not.toContain('Idle')
  })
  test('a server that does not know idleSince (an older one) flags nothing', async () => {
    const run = aRun({ id: 'o1', state: 'running', finishedAt: null, exit: null })
    delete (run as Partial<typeof run>).idleSince
    render(<Screen host={host()} api={fakeApi([run]).api} now={() => 5000} />)
    await settle()
    expect(screen.queryByTestId('idle')).toBeNull()
  })
})
