/** A separate process keeps the browser globals away from the real Queue server. */
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import type { ActivityItem } from 'kehikot-module-protocol'
import type { Api, Overview } from '../src/wire/api.ts'
import type { Host } from '../src/wire/use-kehikot.ts'

GlobalRegistrator.register()
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { Screen } = await import('../src/app.tsx')
const { runs, at, idle, open } = JSON.parse(await Bun.stdin.text()) as {
  runs: Overview['runs'], at: number, idle: number, open: boolean
}
const overview: Overview = { runs, machine: { most: 1, idleAbove: 20, cores: 8, waitMinutes: 1 } }
const api: Api = {
  follow(on) {
    on.overview(overview)
    on.points([{ at, span: 1000, idle, cores: Array(8).fill(100 - idle), load: 0, pressure: null }])
    return () => {}
  },
  runs: async () => overview,
  output: async () => ({ text: '', next: 0, size: 0 }),
  outputChanges: () => () => {},
  cancel: async () => overview,
  move: async () => overview,
  release: async () => overview,
}
let items: ActivityItem[] = []
const host = {
  where: 'hosted', drawsHeader: true, project: 'checks', projectPath: runs[0]!.project,
  projectId: null, epic: null, parts: [], theme: 'light', picked: [],
  header: () => {}, request: async () => ({}),
  activity: (reported: ActivityItem[]) => { items = reported },
} as unknown as Host

const root = createRoot(document.body.appendChild(document.createElement('div')))
const now = () => at
async function show(size: number, item?: string) {
  await act(async () => {
    root.render(<Screen host={host} api={api} now={now} box={{ width: size, height: size }}
      openedItem={item ? { item, n: 1 } : null} />)
  })
  return document.querySelector('[data-level]')?.getAttribute('data-level')
}

await show(200)
const summary = document.querySelector('[data-testid="glance"]')?.textContent
const levels = [await show(320), await show(480), await show(640)]
const item = items.find(row => row.label.includes('first'))
if (open && item) await show(640, item.id)
const focused = document.querySelector('[data-focused="true"]')?.getAttribute('data-run')
const drawer = document.querySelector('[data-testid="drawer"]')?.getAttribute('data-run')
await act(async () => root.unmount())
console.log(JSON.stringify({ summary, levels, item, focused, drawer }))
await GlobalRegistrator.unregister()
