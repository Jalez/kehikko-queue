import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Queue, type Run } from '../queue/queue.ts'
import { Reports } from '../queue/reports.ts'
import { shellSpawner } from '../queue/runner.ts'
import { AGENT_TOKEN } from './world.ts'

/** One isolated scheduler. Advance time and supply CPU samples, but use real
 * process groups, persisted runs, exit files and the normal session reporter. */
export class Controlled {
  now = Date.now()
  idle = 100
  readonly messages: { token: string, body: string }[] = []
  readonly children: Promise<number>[] = []
  readonly reports: Reports
  queue: Queue
  first!: Run
  page!: { summary: string, levels: string[], item: { priority: string, state: string }, focused: string, drawer: string }

  show(open: boolean) {
    const input = JSON.stringify({ runs: this.queue.list(), at: this.now, idle: this.idle, open })
    this.page = JSON.parse(execFileSync(process.execPath, [join(import.meta.dir, 'page.tsx')], {
      input, encoding: 'utf8', timeout: 15_000,
    }))
  }

  constructor(readonly project: string, notice: (run: Run) => string) {
    this.reports = new Reports({
      clock: () => this.now,
      windowMs: 1000,
      send: async (token, body) => {
        this.messages.push({ token, body })
        return { told: 'told', id: 1 }
      },
    }, notice)
    this.queue = this.start()
  }

  private start() {
    const env = { PATH: '/usr/bin:/bin' }
    const owner: Queue = new Queue({
      dir: join(this.project, 'state'),
      capacity: () => ({ most: 1, idleAbove: 20, waitMs: 60_000 }),
      busy: () => ({ load: 0, idle: this.idle, pressure: null, cores: Array(8).fill(100 - this.idle) }),
      clock: () => this.now,
      restoreEnv: () => env,
      sampler: async pids => new Map(pids.map(pid => [pid, new Map([[pid, 0]])])),
      idleMs: 60_000,
      timeLimits: { verify: 120_000 },
      overGraceMs: 30_000,
      ended: run => this.reports.ended(run),
      spawner: {
        start: command => {
          const child = shellSpawner.start(command)
          this.children.push(child.exited)
          // After restart the old scheduler cannot receive process callbacks.
          // Only the new scheduler observing the shell's exit file can finish it.
          return { ...child, exited: child.exited.then(code => this.queue === owner ? code : new Promise<number>(() => {})) }
        },
      },
    })
    return owner
  }

  enqueue(label: string) {
    return this.queue.enqueue({
      argv: ['/bin/sh', '-c', 'i=0; while [ ! -f release-$1 ]; do i=$((i+1)); [ $i -lt 600 ] || exit 99; sleep 0.05; done; exit 7', 'check', label],
      cwd: this.project, env: { PATH: '/usr/bin:/bin' }, kind: 'verify',
      label, refs: [], epic: null, project: this.project,
      asker: { via: 'mcp', said: 'test session', token: AGENT_TOKEN, conversation: null },
    })
  }

  restart() {
    this.queue.stop()
    this.queue = this.start()
    assert.equal(this.queue.get(this.first.id)?.pid, this.first.pid)
    assert.equal(this.queue.get(this.first.id)?.state, 'running')
  }

  async release() {
    writeFileSync(join(this.project, 'release-first'), '')
    assert.equal(await this.children[0], 7)
    this.queue.tick()
  }

  async close() {
    this.queue.stop()
    for (const run of this.queue.list()) {
      if (run.state === 'queued' || run.state === 'running') this.queue.cancel(run.id, { person: true })
    }
    await Promise.all(this.children)
  }
}
