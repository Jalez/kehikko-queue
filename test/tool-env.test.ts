import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { spawnSync } from 'node:child_process'

import { direct } from '../bin/kehikot-queue.ts'
import { forgetLoginEnv, loginEnv, missingToolSaid, notFoundIn, parseEnv, pinnedIn, withLogin, withTools } from '../bin/tool-env.ts'
import { logFile } from '../queue/runner.ts'
import { logsDir } from '../queue/machine.ts'
import { Queue, type Ask } from '../queue/queue.ts'

/*
 * A queued command finds what the person's terminal finds (Jalez/kehikko#793): their login shell's environment, read
 * once and again only when a startup file changed; the project's pinned tools through `mise exec --`; and, when a tool
 * is missing all the same, a result that names it and the PATH it ran with. With a fake shell and a fake mise: the
 * person's own shell is never run here.
 */

const made: string[] = []
const queues: Queue[] = []
afterEach(() => {
  for (const q of queues.splice(0)) q.stop()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
  forgetLoginEnv()
})
const scratch = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `queue-${name}-`))
  made.push(dir)
  return dir
}
const script = (dir: string, name: string, body: string) => {
  const file = join(dir, name)
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

describe('the login shell’s environment', () => {
  /* The suite keeps every real login shell off (test/setup.ts); these use a fake one, so the switch is moved and put back. */
  let was: string | undefined
  beforeEach(() => {
    was = process.env.KEHIKOT_QUEUE_LOGIN_ENV
    process.env.KEHIKOT_QUEUE_LOGIN_ENV = 'fake-shell'
  })
  afterEach(() => {
    process.env.KEHIKOT_QUEUE_LOGIN_ENV = was
  })
  test('read from $SHELL -l -c "env -0": NUL-separated, values with = and newlines kept', () => {
    const home = scratch('home')
    const shell = script(home, 'fakesh', `printf 'PATH=/opt/mise/shims:/usr/bin\\0EDITOR=vim\\0ODD=a=b\\nc\\0PWD=/elsewhere\\0SHLVL=2\\0'`)
    const got = loginEnv({ SHELL: shell, HOME: home, PATH: '/usr/bin:/bin' })
    expect(got.why).toBeNull()
    expect(got.env).toEqual({ PATH: '/opt/mise/shims:/usr/bin', EDITOR: 'vim', ODD: 'a=b\nc', PWD: '/elsewhere', SHLVL: '2' })
    /* The shell's own folder and depth are not the person's setup: a run keeps its own. */
    expect(withLogin({ PATH: '/usr/bin', KEEP: '1' }, got)).toEqual({ PATH: '/opt/mise/shims:/usr/bin', KEEP: '1', EDITOR: 'vim', ODD: 'a=b\nc' })
    expect(parseEnv('A=1\0junk\0B=\0')).toEqual({ A: '1', B: '' })
  })

  test('asked once; asked again only when a shell startup file changed, never on a clock', () => {
    const home = scratch('stamp')
    writeFileSync(join(home, '.zshenv'), 'export PATH=...')
    let asked = 0
    const run = ((_shell: string, args: string[]) => {
      asked += 1
      expect(args).toEqual(['-l', '-c', 'env -0'])
      return { status: 0, stdout: `PATH=/v${asked}\0`, stderr: '', pid: 1, output: [], signal: null }
    }) as unknown as typeof spawnSync
    const env = { SHELL: '/bin/zsh', HOME: home }
    expect(loginEnv(env, run).env?.PATH).toBe('/v1')
    expect(loginEnv(env, run).env?.PATH).toBe('/v1')
    expect(asked).toBe(1)
    const later = new Date(Date.now() + 60_000)
    utimesSync(join(home, '.zshenv'), later, later)
    expect(loginEnv(env, run).env?.PATH).toBe('/v2')
    expect(asked).toBe(2)
  })

  test('a shell that fails or says nothing: no environment, and words saying the run used Queue’s own', () => {
    const home = scratch('broken')
    const broken = script(home, 'brokensh', 'exit 3')
    const got = loginEnv({ SHELL: broken, HOME: home })
    expect(got.env).toBeNull()
    expect(got.why).toContain('could not read your login shell')
    expect(got.why).toContain('exit 3')
    expect(withLogin({ PATH: '/usr/bin' }, got)).toEqual({ PATH: '/usr/bin' })
    /* Off for the test suite. */
    expect(loginEnv({ KEHIKOT_QUEUE_LOGIN_ENV: 'off', SHELL: broken, HOME: home })).toEqual({ env: null, why: null })
  })
})

describe('the project’s pinned tools', () => {
  test('a pin file in the folder or above it, up to the repository’s root; mise exec when mise is on the PATH', () => {
    const repo = scratch('repo')
    mkdirSync(join(repo, '.git'))
    mkdirSync(join(repo, 'packages', 'api'), { recursive: true })
    expect(pinnedIn(join(repo, 'packages', 'api'))).toBeNull()
    writeFileSync(join(repo, 'mise.toml'), '[tools]\nnode = "22"\n')
    expect(pinnedIn(join(repo, 'packages', 'api'))).toBe(join(repo, 'mise.toml'))
    const bin = scratch('bin')
    const mise = script(bin, 'mise', 'exit 0')
    expect(withTools(['bun', 'run', 'test:unit'], repo, { PATH: `${bin}:/usr/bin` })).toEqual({ argv: [mise, 'exec', '--', 'bun', 'run', 'test:unit'], said: `Run through mise exec, since ${join(repo, 'mise.toml')} pins this project's tools.` })
    /* No mise on the PATH, no pin, or already mise: as given. */
    expect(withTools(['bun', 'test'], repo, { PATH: '/usr/bin' }).argv).toEqual(['bun', 'test'])
    expect(withTools(['mise', 'run', 'test'], repo, { PATH: bin }).argv).toEqual(['mise', 'run', 'test'])
    const plain = scratch('plain')
    mkdirSync(join(plain, '.git'))
    expect(withTools(['bun', 'test'], plain, { PATH: bin }).argv).toEqual(['bun', 'test'])
  })
})

describe('a tool that is missing all the same', () => {
  test('each shell’s words for "not found", and the result naming the tool and the PATH', () => {
    expect(notFoundIn('zsh: command not found: node')).toBe('node')
    expect(notFoundIn('bash: node: command not found')).toBe('node')
    expect(notFoundIn('sh: 1: vitest: not found')).toBe('vitest')
    expect(notFoundIn("/usr/bin/env: 'node': No such file or directory")).toBe('node')
    const said = missingToolSaid(127, 'zsh: command not found: node', ['bun', 'run', 'test'], '/usr/bin:/bin')
    expect(said).toStartWith('node was not found on the PATH it ran with: /usr/bin:/bin.')
    expect(missingToolSaid(127, '', ['./run-it'], '/usr/bin')).toStartWith('run-it was not found')
    expect(missingToolSaid(0, 'command not found: node', ['x'], '/usr/bin')).toBeNull()
  })

  test('vitest run without Node on the PATH: said as the environment, not broken tests', () => {
    const said = missingToolSaid(1, "TypeError: undefined is not an object (evaluating 'z.base64')\n vitest v3", ['bun', 'run', 'test:unit'], '/nowhere')
    expect(said).toStartWith('vitest ran without Node on the PATH it ran with: /nowhere')
    expect(missingToolSaid(1, 'FAIL  src/a.test.ts', ['bun', 'test'], '/nowhere')).toBeNull()
  })
})

const ask = (cwd: string, argv: string[], env: Record<string, string>): Ask => ({
  argv,
  cwd,
  env,
  kind: 'verify',
  label: 'suite',
  refs: [],
  epic: null,
  project: null,
  asker: { via: 'mcp', said: 'an agent', token: null, conversation: null },
})

describe('a queued run', () => {
  const queue = (dir: string, envNote?: () => string | null) => {
    const q = new Queue({ dir, capacity: () => ({ most: 2, idleAbove: 30, waitMs: 60_000 }), busy: () => ({ load: 0, idle: null, pressure: null }), ...(envNote ? { envNote } : {}) })
    queues.push(q)
    return q
  }

  test('a program not found: failed, and the result names it and the PATH it ran with', async () => {
    const dir = scratch('q127')
    const q = queue(dir)
    const run = q.enqueue(ask(tmpdir(), ['no-such-tool-793'], { PATH: '/usr/bin:/bin' }))
    await q.wait(run.id, 5000)
    expect(q.get(run.id)!.exit).toBe(127)
    expect(q.get(run.id)!.why).toStartWith('no-such-tool-793 was not found on the PATH it ran with: /usr/bin:/bin.')
  })

  test('in a project that pins its tools: run through mise exec, the log says so, and what the login shell could not give', async () => {
    const dir = scratch('qmise')
    const repo = scratch('pinned')
    mkdirSync(join(repo, '.git'))
    writeFileSync(join(repo, '.tool-versions'), 'nodejs 22.0.0\n')
    const bin = scratch('fakemise')
    script(bin, 'mise', 'echo "mise:$*"; shift 2; exec "$@"')
    const q = queue(dir, () => 'Queue could not read your login shell’s environment (test), so this ran with Queue’s own.')
    const run = q.enqueue(ask(repo, ['sh', '-c', 'echo ran'], { PATH: `${bin}:/usr/bin:/bin` }))
    await q.wait(run.id, 5000)
    expect(q.get(run.id)!.state).toBe('passed')
    const log = readFileSync(logFile(logsDir(dir), run.id), 'utf8')
    expect(log).toContain('kehikot-queue: Queue could not read your login shell’s environment (test), so this ran with Queue’s own.')
    expect(log).toContain(`kehikot-queue: Run through mise exec, since ${join(repo, '.tool-versions')} pins this project's tools.`)
    expect(log).toContain('mise:exec -- sh -c echo ran')
    expect(log).toContain('ran')
    /* What the person sees asked for is what they asked for. */
    expect(q.get(run.id)!.argv).toEqual(['sh', '-c', 'echo ran'])
  })
})

describe('the CLI, running here while Queue is away', () => {
  test('a program not found: exit 127, said with the tool and the PATH', async () => {
    const lines: string[] = []
    const spy = spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => (lines.push(String(chunk)), true)) as never)
    try {
      expect(await direct(['no-such-tool-793'], 'Queue is not running.', false, { PATH: '/usr/bin:/bin', KEHIKOT_QUEUE_LOGIN_ENV: 'off' })).toBe(127)
    } finally {
      spy.mockRestore()
    }
    expect(lines.join('')).toContain('no-such-tool-793 was not found on the PATH it ran with: /usr/bin:/bin.')
  })
})
