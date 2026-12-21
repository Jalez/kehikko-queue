import type { Controlled } from './controlled.ts'
import { spawn } from 'node:child_process'
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'

import { skillPath, type SpacesRunsResult } from 'kehikot-module-protocol'
import { fakeKehikot, type FakeKehikot } from 'kehikot-module-protocol/testing'
import type { GherkinWorld } from 'kehikot-module-protocol/testing/gherkin'
import type { Running } from 'kehikot-module-protocol/run'

import { unqueue } from '../src/components/space-runs.tsx'
import { SPACE_RUNS_ASKED, spaceRunsOf } from '../src/space-runs.ts'
import { MACHINE_ENV } from './machine.ts'

const REPO = dirname(import.meta.dir)

/** The agent's conversation a scenario places in Kehikot: the place token its door calls carry, and its own id. */
export const AGENT_TOKEN = 'queue-agent-conversation-0001'
export const AGENT_CONVERSATION = '4f2a91c0-1111-4222-8333-444455556666'

/** What a door answered: its words, and whether it refused. */
export interface Said {
  status: number
  text: string
  refused: boolean
}

/** What a shell's `kehikot-queue` printed and exited with. */
export interface Shell {
  code: number | null
  out: string
  err: string
}

type Doors = typeof import('../doors.ts')

/**
 * The module, served once for the whole run as `serve.ts` serves an installed copy: the protocol's `run`, the module's
 * doors (`answer`), its CLI door and hold door in front of them (`QUEUE_DOOR`), its manifest, its one queue. Over
 * HTTP, on any free port, in the temporary machine folder (`machine.ts`).
 */
let serving: Promise<{ running: Running; doors: Doors }> | null = null
export function served(): Promise<{ running: Running; doors: Doors }> {
  serving ??= (async () => {
    const { run } = await import('kehikot-module-protocol/run')
    const doors = await import('../doors.ts')
    const { QUEUE_DOOR } = await import('../queue/door.ts')
    const { ID, PREFERRED_PORT } = await import('../manifest.ts')
    const running = await run({
      id: ID,
      prefer: PREFERRED_PORT,
      dir: REPO,
      manifest: doors.MANIFEST,
      answer: (method, path, query, body, ticket) => doors.answer(method, path, query, body, ticket),
      stream: doors.stream,
      build: doors.BUILD,
      ticket: doors.TICKET,
      before: QUEUE_DOOR,
      ours: doors.isOurs,
      onStop: () => doors.queue().stop(),
    })
    doors.servingAt(running.origin)
    doors.queue()
    return { running, doors }
  })()
  return serving
}

/** Stop serving, once the run is over. */
export async function stopServing(): Promise<void> {
  if (!serving) return
  const { running } = await serving
  await running.stop()
}

/** A port nothing listens on: where a Queue that is not running would be. */
async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 1
  await new Promise<void>((done) => server.close(() => done()))
  return port
}

/**
 * One scenario's world: a temporary Kehikot project, and the served module above, reached as each of its callers
 * reaches it — an agent through the MCP door (`/mcp`), a shell through the module's own CLI (`bin/kehikot-queue`), the
 * person through the page's doors with the page's ticket. Runs are real commands, tiny ones, in the project. A run that
 * must hold its slot waits on a named pipe the world writes to when the scenario says it finishes.
 *
 * The world names runs by label; it keeps each run's id and key as the module answered them.
 */
export class QueueWorld implements GherkinWorld {
  controlled?: Controlled
  readonly project: string
  private readonly made: string[] = []
  private readonly envSet = new Map<string, string | undefined>()
  private readonly runs = new Map<string, { id: string; key: string | null }>()
  private readonly holds = new Map<string, string>()
  private readonly leaseIds = new Map<string, { id: string; key: string; port: number }>()
  private readonly settings: string[] = []
  private origin = ''
  private ticket = ''
  private awayUrl: string | null = null
  /** The last thing a door said, to whoever asked. */
  said: Said = { status: 0, text: '', refused: false }
  /** The last shell's `kehikot-queue`. */
  shell: Shell = { code: null, out: '', err: '' }
  /** What a page or log read last. */
  read = ''
  /** The port of the last lease. */
  port = 0
  /** Space runs as the page last read them from Kehikot. */
  spaceRuns: SpacesRunsResult | null = null
  /** Kehikot for this scenario, once a step needs it: the protocol's stand-in, which the served module asks and no other. */
  private host: FakeKehikot | null = null
  private unhost: (() => void) | null = null
  /** The place token the agent's door calls carry, once it is placed. */
  private token: string | null = null
  /** The app restart Kehikot asked Queue to hold: what Queue answered, and its run's id. */
  restartHeld: { held: boolean; ahead: number; why: string } | null = null
  private restartId: string | null = null

  constructor() {
    this.project = this.dir('project')
    mkdirSync(join(this.project, '.kehikot'), { recursive: true })
  }

  private dir(what: string): string {
    const one = realpathSync(mkdtempSync(join(tmpdir(), `kehikko-queue-${what}-`)))
    this.made.push(one)
    return one
  }

  async open(): Promise<void> {
    const { running, doors } = await served()
    this.origin = running.origin
    this.ticket = doors.TICKET
  }

  /** Kehikot, as this scenario has it (`fakeKehikot`, held to Queue's manifest): the served module asks it, and no other, until the end. */
  async kehikot(): Promise<FakeKehikot> {
    if (this.host) return this.host
    const { running, doors } = await served()
    const host = fakeKehikot({ project: this.project, projectName: 'Shop', projectId: 'shop-0001', modules: [{ ...doors.MANIFEST, origin: running.origin }] })
    this.unhost = await host.install()
    this.host = host
    return host
  }

  /** The agent's conversation is placed in Kehikot: from now on its tool calls carry the token. */
  async place(): Promise<void> {
    const host = await this.kehikot()
    host.place(AGENT_TOKEN, { module: 'kehikot.claude', name: 'Claude' }, [], AGENT_CONVERSATION)
    this.token = AGENT_TOKEN
  }

  /** Kehikot asks Queue to hold an app restart behind its runs, as "Restart to update" does; the restart's run is kept by its label. */
  async holdRestart(label: string): Promise<{ held: boolean; ahead: number; why: string }> {
    const host = await this.kehikot()
    const said = await host.holdRestart({ reason: 'app-update', label })
    this.restartHeld = said
    const listed = await this.status()
    const line = listed.text.split('\n').find((one) => one.includes(`— ${JSON.stringify(label)} (restart)`))
    this.restartId = line?.split(' ')[0] ?? null
    return said
  }

  /** The held restart's run id. */
  restart(): string {
    if (!this.restartId) throw new Error('Queue holds no app restart in this scenario')
    return this.restartId
  }

  /** The page reads Space runs from Kehikot, as `useSpaceRuns` does. */
  async lookAtSpaceRuns(): Promise<SpacesRunsResult | null> {
    const host = await this.kehikot()
    this.spaceRuns = spaceRunsOf(await host.request('spaces.runs', { ...SPACE_RUNS_ASKED }))
    return this.spaceRuns
  }

  /** The person's Cancel of a start waiting in Space runs, as the page sends it; then the page reads again. */
  async cancelStart(title: string): Promise<void> {
    const host = await this.kehikot()
    const one = this.spaceRuns?.waiting.find((wait) => wait.title === title)
    if (!one) throw new Error(`Space runs shows no start ${JSON.stringify(title)} waiting`)
    this.read = (await unqueue(host.request as never, one.id)) ?? ''
    await this.lookAtSpaceRuns()
  }

  private async door(path: string, init: RequestInit = {}): Promise<Response> {
    if (!this.origin) await this.open()
    return fetch(`${this.origin}${path}`, init)
  }

  /* ---------------------------------------------------------------- the agent's MCP door */

  /** An agent's tool call on `/mcp`, as an agent CLI makes one. */
  async tool(name: string, args: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Said> {
    const response = await this.door(this.token ? `/mcp?kehikot-place=${encodeURIComponent(this.token)}` : '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    const raw = await response.text()
    let text = raw
    let refused = !response.ok
    try {
      const body = JSON.parse(raw) as { result?: { content?: { text?: string }[]; isError?: boolean }; error?: string | { message?: string } }
      if (body.result) {
        text = (body.result.content ?? []).map((one) => one.text ?? '').join('\n')
        refused ||= body.result.isError === true
      } else if (body.error) text = typeof body.error === 'string' ? body.error : (body.error.message ?? raw)
    } catch {
      /* Not JSON: the words as they came. */
    }
    this.said = { status: response.status, text, refused }
    return this.said
  }

  /** `queue_run` with `sh -c LINE` in the project (or a folder of it); the run is known by its label after. */
  async queue(line: string, label: string, more: Record<string, unknown> = {}): Promise<Said> {
    const said = await this.tool('queue_run', { command: ['sh', '-c', line], cwd: this.project, label, kind: 'task', ...more })
    const found = /^Queued (\S+) \(key (\S+)\)/.exec(said.text)
    if (found) this.runs.set(label, { id: found[1]!, key: found[2]! })
    return said
  }

  id(label: string): string {
    const run = this.runs.get(label)
    if (!run) throw new Error(`no run is labelled ${JSON.stringify(label)} in this scenario`)
    return run.id
  }

  key(label: string): string | null {
    return this.runs.get(label)?.key ?? null
  }

  async wait(label: string): Promise<Said> {
    return this.tool('queue_wait', { id: this.id(label), timeout_seconds: 60 })
  }

  async status(label?: string): Promise<Said> {
    return this.tool('queue_status', label ? { id: this.id(label) } : {})
  }

  /** A run that holds its slot until `finish`: it reads a named pipe nothing writes to yet. */
  async holding(label: string): Promise<void> {
    const pipe = join(this.dir('pipe'), 'go')
    execFileSync('mkfifo', [pipe])
    this.holds.set(label, pipe)
    const said = await this.queue(`cat ${JSON.stringify(pipe)}`, label)
    if (said.refused) throw new Error(said.text)
    await this.until(label, 'running')
  }

  /** Let a holding run end: write to its pipe, which only a reader that is there takes. */
  finish(label: string): void {
    const pipe = this.holds.get(label)
    if (!pipe) throw new Error(`${label} is not a run that holds its slot`)
    const fd = openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK)
    writeSync(fd, 'go\n')
    closeSync(fd)
    this.holds.delete(label)
  }

  /** Wait, by the run's own status, until it is in `state` (within 30 s). */
  async until(label: string, state: string): Promise<void> {
    const end = Date.now() + 30_000
    for (;;) {
      const said = await this.status(label)
      const now = /— (queued|running|passed|failed|cancelled|lost)/.exec(said.text)?.[1]
      if (now === state) return
      if (Date.now() > end) throw new Error(`${label} is ${now ?? 'nowhere'}, not ${state}:\n${said.text}`)
      await new Promise((done) => setTimeout(done, 200))
    }
  }

  /** A program's POST to one of the module's doors, with nothing but the body. */
  async post(path: string, body: Record<string, unknown>): Promise<Said> {
    const response = await this.door(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const text = await response.text()
    this.said = { status: response.status, text, refused: !response.ok }
    return this.said
  }

  /* ---------------------------------------------------------------- the person's page */

  /** One of the person's acts on the page, with the ticket the page is served. */
  async act(body: Record<string, unknown>, ticket: string | null = this.ticket): Promise<Said> {
    const response = await this.door('/api/act', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(ticket ? { 'x-module-ticket': ticket } : {}) },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    this.said = { status: response.status, text, refused: !response.ok }
    return this.said
  }

  /** The person changes a setting in Settings › Modules › Queue (the settings door, with the page's ticket). */
  async setting(key: string, value: unknown): Promise<void> {
    const { SETTINGS_PATH } = await import('kehikot-module-protocol')
    const response = await this.door(SETTINGS_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-module-ticket': this.ticket },
      body: JSON.stringify({ key, value }),
    })
    const body = (await response.json()) as { outcome?: string; why?: string }
    if (body.outcome !== 'saved') throw new Error(`the setting ${key} was not saved: ${body.why ?? JSON.stringify(body)}`)
    this.settings.push(key)
  }

  /** What the page reads of a run: its output so far, or its whole log. */
  async page(path: '/api/output' | '/api/log', label: string): Promise<string> {
    const response = await this.door(`${path}?id=${encodeURIComponent(this.id(label))}`)
    const raw = await response.text()
    try {
      const body = JSON.parse(raw) as { text?: string }
      this.read = body.text ?? raw
    } catch {
      this.read = raw
    }
    return this.read
  }

  /* ---------------------------------------------------------------- a shell's CLI */

  /** Queue is not running, as far as the CLI can tell: it looks at an address nothing answers. */
  async away(): Promise<void> {
    this.awayUrl = `http://127.0.0.1:${await closedPort()}`
  }

  /** `kehikot-queue ARGS` in the project, as a shell or a hook runs it. */
  async cli(args: string[], env: Record<string, string> = {}): Promise<Shell> {
    if (!this.origin) await this.open()
    const bun = dirname(process.execPath)
    const child = spawn(join(REPO, 'bin', 'kehikot-queue'), args, {
      cwd: this.project,
      env: {
        ...(process.env as Record<string, string>),
        ...MACHINE_ENV,
        PATH: `${bun}${delimiter}${process.env.PATH ?? ''}`,
        KEHIKOT_QUEUE_URL: this.awayUrl ?? this.origin,
        KEHIKOT_QUEUE_PATIENCE: '0',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()))
    const code = await new Promise<number | null>((done) => child.on('close', (exit) => done(exit)))
    this.shell = { code, out, err }
    /* A detached run says its id on stdout ("Queued as r…"); a waiting one on stderr, as it goes ("r… is running"). */
    const queued = /Queued as (r[a-z0-9]+)/.exec(out) ?? /\b(r[a-z0-9]{10,})\b/.exec(err)
    if (queued && args.includes('--label')) this.runs.set(args[args.indexOf('--label') + 1]!, { id: queued[1]!, key: null })
    return this.shell
  }

  /* ---------------------------------------------------------------- dev servers */

  async lease(label: string): Promise<Said> {
    const server = `Bun.serve({ port: Number(process.env.PORT), hostname: '127.0.0.1', fetch: () => new Response('the dev server of ${label}') })`
    const said = await this.tool('queue_lease', { command: [process.execPath, '-e', server], cwd: this.project, label, port_range: '6380-6399' })
    const found = /^Leased (\S+) \(key (\S+)\): the dev server runs on port (\d+)/.exec(said.text)
    if (found) {
      this.port = Number(found[3])
      this.leaseIds.set(label, { id: found[1]!, key: found[2]!, port: this.port })
    }
    return said
  }

  leaseOf(label: string): { id: string; key: string; port: number } {
    const lease = this.leaseIds.get(label)
    if (!lease) throw new Error(`no dev server is labelled ${JSON.stringify(label)} in this scenario`)
    return lease
  }

  /* ---------------------------------------------------------------- the rest */

  /** A file in the project. */
  write(file: string, text: string): void {
    mkdirSync(dirname(join(this.project, file)), { recursive: true })
    writeFileSync(join(this.project, file), text)
  }

  /** An environment variable in the module's process, put back at the end. */
  setEnv(name: string, value: string): void {
    if (!this.envSet.has(name)) this.envSet.set(name, process.env[name])
    process.env[name] = value
  }

  async skill(name: string): Promise<string> {
    const response = await this.door(skillPath(name))
    this.read = await response.text()
    return this.read
  }

  async end(): Promise<void> {
    await this.controlled?.close()
    /* Nothing this scenario asked for goes on into the next: what still waits or runs is cancelled, as the person would. */
    for (const label of this.holds.keys()) {
      try {
        this.finish(label)
      } catch {
        /* Its reader is gone already. */
      }
    }
    for (const [, run] of this.runs) await this.act({ op: 'cancel', id: run.id }).catch(() => null)
    /* A held app restart left waiting would hold every later scenario's runs behind it. */
    if (this.restartId) await this.act({ op: 'cancel', id: this.restartId }).catch(() => null)
    for (const [, lease] of this.leaseIds) await this.act({ op: 'release', id: lease.id }).catch(() => null)
    for (const key of this.settings.splice(0)) await this.setting(key, 0).catch(() => null)
    for (const [name, value] of this.envSet) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    this.unhost?.()
    await this.host?.close()
    for (const one of this.made) rmSync(one, { recursive: true, force: true })
  }
}
