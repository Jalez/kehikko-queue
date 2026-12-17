import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { latestRuns } from 'kehikot-module-protocol'
import { readRuns } from 'kehikot-module-protocol/serve'

import { ended, KEPT_FINISHED, LOG_DAYS, LOST_WHY, Queue, type Ask } from '../queue/queue.ts'
import { runEnv } from '../queue/env.ts'
import { projectOf, publish } from '../store.ts'
import { inboxItems } from '../src/inbox.ts'

/*
 * The queue with real processes: harmless shell commands, a scratch folder, and a capacity the test
 * sets. What is held here is that going through the queue changes nothing about a run's result.
 */
const made: string[] = []
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-'))
  made.push(dir)
  return dir
}
const queues: Queue[] = []
afterEach(() => {
  for (const q of queues.splice(0)) q.stop()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function queue(over: { most?: number; idle?: number; clock?: () => number; dir?: string; publish?: (project: string, runs: ReturnType<Queue['resultsFor']>) => void } = {}) {
  const q = new Queue({
    dir: over.dir ?? scratch(),
    capacity: () => ({ most: over.most ?? 2, idleAbove: 30, waitMs: 10 * 60_000 }),
    busy: () => ({ load: 0, idle: over.idle ?? null, pressure: null, cores: Array.from({ length: 12 }, () => 0) }),
    ...(over.clock ? { clock: over.clock } : {}),
    ...(over.publish ? { publish: over.publish } : {}),
  })
  queues.push(q)
  return q
}

const ask = (argv: string[], over: Partial<Ask> = {}): Ask => ({
  argv,
  cwd: tmpdir(),
  env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  kind: 'verify',
  label: 'harmless',
  refs: [],
  epic: null,
  project: null,
  asker: { via: 'cli', said: 'a test', token: null, conversation: null },
  ...over,
})

describe('the clock', () => {
  const ticking = (over: { dir?: string; settling?: () => number; idle?: () => number | null } = {}) => {
    const q = new Queue({
      dir: over.dir ?? scratch(),
      capacity: () => ({ most: 2, idleAbove: 30, waitMs: 10 * 60_000 }),
      busy: () => ({ load: 0, idle: over.idle?.() ?? null, pressure: null, cores: Array.from({ length: 12 }, () => 0) }),
      tickMs: 20,
      ...(over.settling ? { settling: over.settling } : {}),
    })
    queues.push(q)
    return q
  }

  test('runs while a run does, also one picked up after a restart, and stops with the last', async () => {
    const dir = scratch()
    const q = ticking({ dir })
    expect(q.ticking).toBe(false)
    const run = q.enqueue(ask(['sleep', '1']))
    expect(q.ticking).toBe(true)
    /* A second queue over the same folder is this one after a restart: only its clock can see the run end. */
    const after = ticking({ dir })
    expect(after.ticking).toBe(true)
    expect((await after.wait(run.id, 10_000))?.state).toBe('passed')
    await q.wait(run.id, 10_000)
    expect([q.ticking, after.ticking]).toEqual([false, false])
  })

  test('runs while one waits, and never again once the queue is stopped', () => {
    const q = ticking({ idle: () => 0 })
    const run = q.enqueue(ask(['true']))
    expect(run.state).toBe('queued')
    expect(q.ticking).toBe(true)
    q.stop()
    q.cancel(run.id, { person: true })
    q.enqueue(ask(['true']))
    expect(q.ticking).toBe(false)
  })

  test('the first run after a quiet while starts when the machine has been read, not on a guess', async () => {
    let readAt = Date.now() + 200
    let idle: number | null = null
    const q = ticking({ settling: () => Math.max(0, readAt - Date.now()), idle: () => (Date.now() < readAt ? null : idle) })
    idle = 100
    const run = q.enqueue(ask(['true']))
    expect(run.state).toBe('queued')
    expect((await q.wait(run.id, 5_000))?.state).toBe('passed')
    expect(q.get(run.id)!.startedAt!).toBeGreaterThanOrEqual(readAt)
    /* And a machine that turns out busy holds it. */
    readAt = Date.now() + 100
    idle = 0
    const held = q.enqueue(ask(['true']))
    await new Promise((done) => setTimeout(done, 250))
    expect(q.get(held.id)!.state).toBe('queued')
  })
})

describe('a run through the queue', () => {
  test('passes its exit code through unchanged, and keeps its output', async () => {
    const q = queue()
    const run = q.enqueue(ask(['sh', '-c', 'echo out; echo err >&2; sleep 1; exit 3']))
    expect(run.state).toBe('running')
    const done = await q.wait(run.id, 10_000)
    expect(done?.state).toBe('failed')
    expect(done?.exit).toBe(3)
    expect(q.output(run.id, 0).text).toBe('out\nerr\n')
    expect(q.tail(run.id)).toContain('err')
  })

  test('exit 0 is passed', async () => {
    const q = queue()
    const run = q.enqueue(ask(['sh', '-c', 'exit 0']))
    expect((await q.wait(run.id, 10_000))?.state).toBe('passed')
  })

  test('a command that is not there fails as the shell says: 127', async () => {
    const q = queue()
    const run = q.enqueue(ask(['no-such-command-here-kq']))
    const done = await q.wait(run.id, 10_000)
    expect(done?.exit).toBe(127)
  })

  test('runs in its folder with its environment', async () => {
    const q = queue()
    const cwd = scratch()
    const run = q.enqueue(ask(['sh', '-c', 'pwd; echo "$ONE"'], { cwd, env: { PATH: process.env.PATH!, ONE: 'kept' } }))
    await q.wait(run.id, 10_000)
    expect(q.output(run.id, 0).text).toContain('kept')
    expect(q.output(run.id, 0).text).toContain(cwd.split('/').pop()!)
  })

  test('cancel stops a running run and its whole process group', async () => {
    const q = queue()
    const marker = join(scratch(), 'child-ran')
    const run = q.enqueue(ask(['sh', '-c', `(sleep 2; touch ${marker}) & sleep 5`]))
    await Bun.sleep(300)
    expect(q.cancel(run.id, { person: true })).toBeNull()
    expect(q.get(run.id)?.state).toBe('cancelled')
    await Bun.sleep(2500)
    expect(existsSync(marker)).toBe(false)
  })

  test('a waiting run is cancelled before it starts; only its owner or the person may', async () => {
    const q = queue({ most: 1 })
    const first = q.enqueue(ask(['sh', '-c', 'sleep 1']))
    const second = q.enqueue(ask(['sh', '-c', 'exit 0'], { asker: { via: 'mcp', said: 'x', token: 'tok-a-long-enough-token-1234', conversation: null } }))
    expect(q.get(second.id)?.state).toBe('queued')
    expect(q.cancel(second.id, { key: 'wrong' })).toContain('not yours')
    expect(q.cancel(second.id, { token: 'tok-b-long-enough-token-1234' })).toContain('not yours')
    expect(q.cancel(second.id, { token: 'tok-a-long-enough-token-1234' })).toBeNull()
    expect(q.cancel(first.id, { key: first.key })).toBeNull()
  })
})

describe('capacity, with real runs', () => {
  test('no more than the most at once; the next starts when one ends', async () => {
    const q = queue({ most: 1 })
    const a = q.enqueue(ask(['sh', '-c', 'sleep 1']))
    const b = q.enqueue(ask(['sh', '-c', 'exit 0']))
    expect(q.get(a.id)?.state).toBe('running')
    expect(q.get(b.id)?.state).toBe('queued')
    expect(q.view(q.get(b.id)!).waiting).toContain('Next: waiting for one of the 1 running')
    await q.wait(a.id, 10_000)
    expect((await q.wait(b.id, 10_000))?.state).toBe('passed')
    expect(q.get(b.id)!.startedAt!).toBeGreaterThanOrEqual(q.get(a.id)!.finishedAt!)
  })

  test('a busy machine holds runs until their longest wait, then one starts', async () => {
    let now = 1_000_000
    const q = queue({ idle: 5, clock: () => now })
    const run = q.enqueue(ask(['sh', '-c', 'exit 0']))
    expect(q.get(run.id)?.state).toBe('queued')
    now += 10 * 60_000
    q.tick()
    expect(q.get(run.id)?.state).toBe('running')
    expect(q.get(run.id)?.overdue).toBe(true)
    await q.wait(run.id, 10_000)
  })
})

describe('a restart of the queue', () => {
  test('a waiting run is ended as cancelled (its environment was in memory only); a running one is picked up with its exit code', async () => {
    const dir = scratch()
    const first = queue({ dir, most: 1 })
    const running = first.enqueue(ask(['sh', '-c', 'sleep 1; exit 4']))
    const waiting = first.enqueue(ask(['sh', '-c', 'exit 0']))
    first.stop()
    const kept = readFileSync(join(dir, 'runs.json'), 'utf8')
    expect(kept).not.toContain('"env"')
    expect(kept).not.toContain('PATH')
    const second = queue({ dir, most: 1 })
    expect(second.get(waiting.id)?.state).toBe('cancelled')
    expect(second.get(waiting.id)?.why).toContain('restarted')
    expect(second.get(running.id)?.state).toBe('running')
    await Bun.sleep(1500)
    second.tick()
    expect(second.get(running.id)?.state).toBe('failed')
    expect(second.get(running.id)?.exit).toBe(4)
  })
})

describe('publishing run results to the project', () => {
  test('a run for a ref shows in the project\'s runs.json, read as the protocol reads it', async () => {
    const project = scratch()
    mkdirSync(join(project, '.kehikot'))
    const q = queue({ publish: (path, runs) => publish(path, runs) })
    const run = q.enqueue(ask(['sh', '-c', 'exit 0'], { project, refs: ['!3907'], label: 'unit', epic: 'queue' }))
    await q.wait(run.id, 10_000)
    const read = readRuns(project)
    expect(read).toHaveLength(1)
    expect(read[0]).toMatchObject({ id: run.id, from: 'queue', label: 'unit', state: 'passed', exit: 0, refs: ['!3907'], epic: 'queue' })
    expect(latestRuns(read, '!3907').map((one) => one.state)).toEqual(['passed'])
    expect(readFileSync(join(project, '.kehikot', 'queue', '.gitignore'), 'utf8')).toContain('runs.json')
  })
  test('a folder that is not a Kehikot project is never written', () => {
    const folder = scratch()
    expect(publish(folder, [])).toBeNull()
    expect(existsSync(join(folder, '.kehikot'))).toBe(false)
  })
})

describe('the project a working folder belongs to', () => {
  const git = (...args: string[]) => {
    const done = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args])
    if (done.exitCode !== 0) throw new Error(done.stderr.toString())
  }
  /* A home folder with a `.kehikot/` left from when it was once opened, and a project in a repository under it. */
  const home = () => {
    const root = realpathSync(scratch())
    mkdirSync(join(root, '.kehikot'))
    const project = join(root, 'workspace', 'proj')
    mkdirSync(join(project, '.kehikot'), { recursive: true })
    mkdirSync(join(project, 'packages', 'a'), { recursive: true })
    git('init', '-q', project)
    git('-C', project, 'commit', '-q', '--allow-empty', '-m', 'first')
    return { root, project }
  }

  test('a worktree beside the project is the project\'s, not a stray .kehikot above both', () => {
    const { root, project } = home()
    const worktree = join(root, 'workspace', 'proj-wt', 'feature-x')
    git('-C', project, 'worktree', 'add', '-q', '-b', 'feature-x', worktree)
    mkdirSync(join(worktree, 'src'))
    expect(projectOf(worktree)).toBe(project)
    expect(projectOf(join(worktree, 'src'))).toBe(project)
  })
  test('a subfolder of a project is still in it, and so is a repository inside its folder', () => {
    const { project } = home()
    expect(projectOf(join(project, 'packages', 'a'))).toBe(project)
    git('init', '-q', join(project, 'packages', 'a'))
    expect(projectOf(join(project, 'packages', 'a'))).toBe(project)
  })
  test('a folder outside any repository still finds the nearest project above it', () => {
    const { root } = home()
    const folder = join(root, 'notes', 'today')
    mkdirSync(folder, { recursive: true })
    expect(projectOf(folder)).toBe(root)
  })
  test('a project found inside the work tree is answered without asking git; a failing git keeps the old answer', () => {
    const { root, project } = home()
    const other = join(root, 'workspace', 'other')
    git('init', '-q', other)
    const bin = join(root, 'bin')
    const asked = join(root, 'git-asked')
    mkdirSync(bin)
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${asked}'\nexit 1\n`, { mode: 0o755 })
    /* A child process, because Bun looks commands up on the PATH it started with. */
    const child = Bun.spawnSync([process.execPath, '-e', `import { projectOf } from ${JSON.stringify(join(import.meta.dir, '..', 'store.ts'))}; console.log(JSON.stringify(JSON.parse(process.env.FOLDERS).map(projectOf)))`], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FOLDERS: JSON.stringify([join(project, 'packages', 'a'), other]) },
    })
    expect(child.exitCode).toBe(0)
    expect(JSON.parse(child.stdout.toString())).toEqual([project, root])
    expect(readFileSync(asked, 'utf8').trim().split('\n')).toHaveLength(1)
  })
})

describe('the environment a run gets', () => {
  test('secret-looking names are left out unless kept; Kehikot\'s plumbing only for an agent', () => {
    const got = runEnv({ PATH: '/bin', GITHUB_TOKEN: 'x', AWS_SECRET_ACCESS_KEY: 'y', NPM_PASSWORD: 'z', KEHIKOT_QUEUE_DIR: '/q', HOME: '/h' }, ['GITHUB_TOKEN'])
    expect(got).toEqual({ env: { PATH: '/bin', GITHUB_TOKEN: 'x', KEHIKOT_QUEUE_DIR: '/q', HOME: '/h' }, dropped: ['AWS_SECRET_ACCESS_KEY', 'NPM_PASSWORD'] })
    const agent = runEnv({ PATH: '/bin', KEHIKOT_QUEUE_DIR: '/q', PORT: '8110' }, [], true)
    expect(agent).toEqual({ env: { PATH: '/bin' }, dropped: [] })
    expect(runEnv('no')).toEqual({ why: expect.any(String) })
  })
})

describe('results never ask for the person', () => {
  test('a failure, a pass and an expected red are all quiet in the Inbox, and keep the command\'s own result', async () => {
    const q = queue()
    const red = q.enqueue(ask(['sh', '-c', 'exit 1'], { project: '/p', label: 'unit' }))
    const green = q.enqueue(ask(['sh', '-c', 'exit 0'], { project: '/p', label: 'unit (rerun)' }))
    const expected = q.enqueue(ask(['sh', '-c', 'exit 1'], { project: '/p', label: 'C2 RED', expect: 'fail' }))
    const surprise = q.enqueue(ask(['sh', '-c', 'exit 0'], { project: '/p', label: 'C3 RED', expect: 'fail' }))
    for (const run of [red, green, expected, surprise]) await q.wait(run.id, 10_000)
    const items = inboxItems(q.list(), Date.now())
    expect(items).toHaveLength(4)
    expect(items.every((one) => one.state === 'done' && one.priority === 'low')).toBe(true)
    expect(items.find((one) => one.id === `run:${expected.id}`)?.label).toContain('failed as expected')
    expect(items.find((one) => one.id === `run:${surprise.id}`)?.label).toContain('expected to fail')
    expect(q.get(red.id)?.state).toBe('failed')
    expect(q.get(expected.id)?.state).toBe('failed')
  })
  test('what 0.6.0 kept on a run for asking the person is dropped as the runs are read', () => {
    const dir = scratch()
    const now = Date.now()
    const kept = { id: 'old-red', key: 'k', label: 'final', kind: 'verify', refs: [], epic: null, project: '/p', argv: ['bun', 'test'], cwd: '/p', asker: { via: 'mcp', said: 'x', token: null, conversation: null }, origin: null, why: null, pri: 1, rank: 1, pid: null, overdue: false, state: 'failed', exit: 1, queuedAt: now - 5000, startedAt: now - 5000, finishedAt: now - 4000, seenAt: now - 3000, seenBy: 'person', supersededBy: 'x', askerToldAt: now - 3000 }
    writeFileSync(join(dir, 'runs.json'), JSON.stringify({ version: 1, runs: [kept] }))
    const run = queue({ dir }).get('old-red') as unknown as Record<string, unknown>
    expect(run.state).toBe('failed')
    for (const key of ['seenAt', 'seenBy', 'supersededBy', 'askerToldAt']) expect(key in run).toBe(false)
  })
})

describe('a run whose process ended without reporting', () => {
  test('is marked lost, says so in words, and frees its slot for the next run', async () => {
    const dir = scratch()
    const first = queue({ dir, most: 1 })
    const run = first.enqueue(ask(['sh', '-c', 'sleep 60'], { project: '/p' }))
    first.stop()
    /* The queue came back and holds the run by its pid only; then the run's whole group is killed, so it writes no exit code. */
    const second = queue({ dir, most: 1 })
    const next = second.enqueue(ask(['sh', '-c', 'exit 0']))
    expect(second.get(next.id)?.state).toBe('queued')
    process.kill(-run.pid!, 'SIGKILL')
    await Bun.sleep(200)
    second.tick()
    const lost = second.get(run.id)!
    expect(lost.state).toBe('lost')
    expect(lost.exit).toBeNull()
    expect(lost.why).toBe(LOST_WHY)
    expect(lost.why).toContain('ended without reporting')
    expect(ended(lost.state)).toBe(true)
    /* The slot is free: the waiting run started, and ran. */
    expect((await second.wait(next.id, 10_000))?.state).toBe('passed')
    /* The project is told it failed (the protocol has no `lost`), and the page says what it is. */
    expect(second.resultsFor('/p').map((one) => one.state)).toEqual(['failed'])
    expect(second.view(lost).state).toBe('lost')
  })

  test('a run still running is left alone, and one that wrote its exit code is its own result', async () => {
    const dir = scratch()
    const first = queue({ dir, most: 2 })
    const alive = first.enqueue(ask(['sh', '-c', 'sleep 60']))
    const done = first.enqueue(ask(['sh', '-c', 'exit 5']))
    first.stop()
    await Bun.sleep(300)
    const second = queue({ dir, most: 2 })
    second.tick()
    expect(second.get(alive.id)?.state).toBe('running')
    expect(second.get(done.id)?.state).toBe('failed')
    expect(second.get(done.id)?.exit).toBe(5)
    process.kill(-alive.pid!, 'SIGKILL')
  })

  test('a pid that another process has taken is not the run', async () => {
    const dir = scratch()
    const first = queue({ dir, most: 1 })
    const run = first.enqueue(ask(['sh', '-c', 'sleep 60']))
    first.stop()
    process.kill(-run.pid!, 'SIGKILL')
    /* This test process is a live pid that leads no group of that number: kept as the run's pid, it is alive, but it is not the run. */
    const kept = JSON.parse(readFileSync(join(dir, 'runs.json'), 'utf8'))
    kept.runs[0].pid = process.pid
    writeFileSync(join(dir, 'runs.json'), JSON.stringify(kept))
    const second = queue({ dir, most: 1 })
    second.tick()
    expect(second.get(run.id)?.state).toBe('lost')
  })
})

describe('what is kept of finished runs', () => {
  test('a run older than LOG_DAYS goes as the next one ends, not only when the queue starts again', () => {
    let now = 1_000_000_000
    const q = queue({ most: 0, clock: () => now })
    const old = q.enqueue(ask(['true'], { label: 'old' }))
    expect(q.cancel(old.id, { person: true })).toBeNull()
    expect(q.get(old.id)?.state).toBe('cancelled')
    now += LOG_DAYS * 86_400_000 + 60_000
    const fresh = q.enqueue(ask(['true'], { label: 'fresh' }))
    expect(q.get(old.id)).toBeDefined()
    expect(q.cancel(fresh.id, { person: true })).toBeNull()
    expect(q.get(old.id)).toBeUndefined()
    expect(q.list().map((one) => one.id)).toEqual([fresh.id])
  })

  test('no more than KEPT_FINISHED, the newest kept', () => {
    let now = 1_000_000_000
    const q = queue({ most: 0, clock: () => now })
    const ids: string[] = []
    for (let i = 0; i <= KEPT_FINISHED; i += 1) {
      now += 1
      const run = q.enqueue(ask(['true'], { label: `r${i}` }))
      q.cancel(run.id, { person: true })
      ids.push(run.id)
    }
    expect(q.list()).toHaveLength(KEPT_FINISHED)
    expect(q.get(ids[0]!)).toBeUndefined()
    expect(q.get(ids.at(-1)!)).toBeDefined()
  })
})
