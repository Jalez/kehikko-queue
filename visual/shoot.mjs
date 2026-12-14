// Photographs Queue's page in a fixture (visual/fixture.tsx, built into visual/out/) at the widths a container is
// drawn at, 380, 280 and 200 px, light and dark: the Whole computer chart with a run held for cores, and calm.
// Writes PNGs to visual/shots/ and fails when a page is wider than its window, the page threw, or a chart's axis
// label crosses its chart's box or another label (`axisLabelsWrong`).
//
//   node visual/shoot.mjs        (after `bunx vite build --config visual/vite.config.ts`; see .github/workflows/visual.yml)
//
// The built page is answered from visual/out/ by Playwright itself (`context.route`) under a made-up address: no
// server is started and no port is taken, and Chromium runs the module script it would refuse from a file:// address.

import { existsSync, statSync } from 'node:fs'
import { dirname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, 'out')
const shots = join(here, 'shots')
const origin = 'http://fixture.invalid/'

/** A request for the made-up address, answered from the build; anything outside it is refused. */
async function answer(route) {
  const path = normalize(join(out, decodeURIComponent(new URL(route.request().url()).pathname)))
  const file = path.endsWith(sep) ? join(path, 'index.html') : path
  if (!file.startsWith(out + sep) || !existsSync(file) || !statSync(file).isFile()) return route.fulfill({ status: 404 })
  return route.fulfill({ path: file })
}

/* 640: wide enough for the three charts side by side. */
const WIDTHS = [640, 380, 280, 200]
const THEMES = ['light', 'dark']
const CASES = [
  /* The CPU chart is drawn at once; Space runs and its chart once the last of its reads on news is answered. */
  { name: 'cpu-held', query: 'case=held', wait: '[data-space-reads="7"] [data-testid="tile-space-runs"] svg', axes: true },
  { name: 'cpu-calm', query: 'case=calm', wait: '[data-testid="tile-load"] svg', axes: true },
]

/**
 * Every chart's axis labels (times along the bottom, values up the side), measured as drawn: each one's box inside
 * its chart's box (the <svg>, which clips what crosses it), and no two of one axis overlapping. Recharts 2 draws a
 * label inside its axis's layer, Recharts 3 in a layer of labels beside it: both are read. Returns a sentence per
 * wrong label, and how many labels were measured (none measured on a page with axes is wrong too: the check would
 * have passed without looking).
 */
function axisLabelsWrong() {
  const wrong = []
  let measured = 0
  for (const svg of document.querySelectorAll('svg.recharts-surface')) {
    const chart = svg.getBoundingClientRect()
    for (const side of ['x', 'y']) {
      const texts = new Set(svg.querySelectorAll(`.recharts-${side}Axis text, .recharts-${side}Axis-tick-labels text`))
      const boxes = [...texts].filter((text) => text.textContent).map((text) => ({ text: text.textContent, box: text.getBoundingClientRect() }))
      measured += boxes.length
      for (const { text, box } of boxes) {
        if (box.left < chart.left - 0.5 || box.right > chart.right + 0.5 || box.top < chart.top - 0.5 || box.bottom > chart.bottom + 0.5)
          wrong.push(`"${text}" crosses its chart: label ${box.left.toFixed(1)}–${box.right.toFixed(1)} × ${box.top.toFixed(1)}–${box.bottom.toFixed(1)}, chart ${chart.left.toFixed(1)}–${chart.right.toFixed(1)} × ${chart.top.toFixed(1)}–${chart.bottom.toFixed(1)}`)
      }
      const across = side === 'x'
      const sorted = boxes.sort((a, b) => (across ? a.box.left - b.box.left : a.box.top - b.box.top))
      for (let i = 1; i < sorted.length; i++)
        if (across ? sorted[i].box.left < sorted[i - 1].box.right : sorted[i].box.top < sorted[i - 1].box.bottom) wrong.push(`"${sorted[i - 1].text}" and "${sorted[i].text}" overlap`)
    }
  }
  return { wrong, measured }
}

const browser = await chromium.launch()
const wrong = []
/** How many axis labels each case had measured, over its widths and themes: a case with axes and none is wrong. */
const measured = new Map()
try {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      for (const shot of CASES) {
        const context = await browser.newContext({ viewport: { width, height: 720 }, deviceScaleFactor: 2, colorScheme: theme })
        await context.route(`${origin}**`, answer)
        const page = await context.newPage()
        const errors = []
        page.on('pageerror', (error) => errors.push(String(error)))
        await page.goto(`${origin}?${shot.query}&theme=${theme}`)
        await page.waitForSelector(shot.wait)
        if (errors.length) wrong.push(`${shot.name} ${width} ${theme}: ${errors.join('; ')}`)
        const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector('[data-kehikot-scroll]')?.scrollWidth ?? 0))
        if (wide > width) wrong.push(`${shot.name} at ${width}px ${theme}: ${wide}px wide`)
        const labels = await page.evaluate(axisLabelsWrong)
        for (const label of labels.wrong) wrong.push(`${shot.name} at ${width}px ${theme}: ${label}`)
        measured.set(shot.name, (measured.get(shot.name) ?? 0) + labels.measured)
        const file = join(shots, `queue-${shot.name}-${width}-${theme}.png`)
        await page.screenshot({ path: file, fullPage: true })
        console.log(file)
        await context.close()
      }
    }
  }
} finally {
  await browser.close()
}
for (const shot of CASES) if (shot.axes && !measured.get(shot.name)) wrong.push(`${shot.name}: no axis label was measured at any width`)
if (wrong.length) {
  console.error(`Not right:\n${wrong.join('\n')}`)
  process.exit(1)
}
