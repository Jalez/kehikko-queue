import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { RunResult } from 'kehikot-module-protocol'

import { publish } from '../store.ts'

/**
 * On the tree of spaces runs are the whole project's, so they are Root's: `.kehikot/modules/queue/`. The flat
 * `.kehikot/queue/` moves there once, on the first publish after the host moved the project, and is kept.
 */

const home = mkdtempSync(join(tmpdir(), 'kehikko-queue-tree-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))
let n = 0
const project = () => {
  const dir = join(home, `p${n++}`)
  mkdirSync(join(dir, '.kehikot'), { recursive: true })
  return dir
}

/** What the host's own move leaves: Root's switch, `modules/host/space.json`. */
const moveToTree = (dir: string) => {
  mkdirSync(join(dir, '.kehikot', 'modules', 'host'), { recursive: true })
  writeFileSync(join(dir, '.kehikot', 'modules', 'host', 'space.json'), '{}')
}

const run = (id: string): RunResult => ({ id, label: 'unit', kind: 'verify', state: 'passed', refs: ['!1'], queuedAt: 1, startedAt: 2, finishedAt: 3, exit: 0 }) as RunResult
const ids = (file: string) => (JSON.parse(readFileSync(file, 'utf8')) as { runs: { id: string }[] }).runs.map((one) => one.id)

describe('on the tree of spaces', () => {
  test('the flat folder moves to Root once, on the first publish, and the old folder is kept as it was', () => {
    const dir = project()
    expect(publish(dir, [run('a')])).toBeNull()
    const flat = join(dir, '.kehikot', 'queue', 'runs.json')
    const before = readFileSync(flat, 'utf8')
    moveToTree(dir)

    expect(publish(dir, [run('a'), run('b')])).toBeNull()
    const root = join(dir, '.kehikot', 'modules', 'queue')
    expect(ids(join(root, 'runs.json'))).toEqual(['a', 'b'])
    expect(existsSync(join(root, 'moved.json'))).toBe(true)
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toContain('runs.json')
    expect(readFileSync(flat, 'utf8')).toBe(before)

    /* Once: the next publish writes Root's file only. */
    expect(publish(dir, [run('c')])).toBeNull()
    expect(ids(join(root, 'runs.json'))).toEqual(['c'])
    expect(readFileSync(flat, 'utf8')).toBe(before)
  })

  test('a project with nothing to move publishes into Root from the start, never the flat folder', () => {
    const dir = project()
    moveToTree(dir)
    expect(publish(dir, [run('a')])).toBeNull()
    expect(ids(join(dir, '.kehikot', 'modules', 'queue', 'runs.json'))).toEqual(['a'])
    expect(existsSync(join(dir, '.kehikot', 'queue'))).toBe(false)
  })

  test('a Root folder that already holds something without the switch is refused with a sentence, and nothing is written', () => {
    const dir = project()
    publish(dir, [run('a')])
    moveToTree(dir)
    mkdirSync(join(dir, '.kehikot', 'modules', 'queue'), { recursive: true })
    writeFileSync(join(dir, '.kehikot', 'modules', 'queue', 'runs.json'), '{}')
    expect(publish(dir, [run('b')])).toContain('already holds something')
    expect(readFileSync(join(dir, '.kehikot', 'modules', 'queue', 'runs.json'), 'utf8')).toBe('{}')
  })
})
