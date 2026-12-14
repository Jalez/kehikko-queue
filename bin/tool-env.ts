import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'

/**
 * The tools a run finds (Jalez/kehikko#793): the person's login-shell environment, the project's pinned tool versions,
 * and, when a tool is missing all the same, words that name it and the PATH it was looked for on. Shared by Queue's
 * server (a run an agent asked for) and the CLI (a command run here while Queue is away). Only node's built-in modules,
 * as the rest of the CLI.
 *
 * - `loginEnv`: what the person's own shell would give a command: `$SHELL -l -c 'env -0'` (a login shell reads
 *   `.zshenv` and `.zprofile`, where version managers such as mise put their shims), with a short timeout. Kept for
 *   this process and read again only when one of the shell's startup files changed (their times, looked at on the next
 *   run, never on a timer). When it cannot be read, the caller keeps the environment it had and says so.
 * - `withTools`: a command in a folder whose repository pins its tools (`mise.toml`, `.mise.toml`, `.tool-versions`) is
 *   run through `mise exec --` when mise is on the PATH, so it gets the versions the project asks for.
 * - `missingToolSaid`: a run that failed because a program was not found (exit 127, "command not found") or ran on
 *   the wrong runtime (vitest without Node, so another runtime stood in) says which tool, and the PATH it ran with.
 */

type Env = Record<string, string | undefined>

/** The shell startup files whose change means the login environment may have changed. */
export const STARTUP_FILES = ['.zshenv', '.zprofile', '.zshrc', '.zlogin', '.bash_profile', '.bash_login', '.bashrc', '.profile'] as const

/** How long the login shell may take to say its environment, in ms. */
export const LOGIN_ENV_MS = 5_000

export interface LoginEnv {
  /** The login shell's environment, or null when it could not be read. */
  env: Record<string, string> | null
  /** Why it could not be read, in words for the run's log; null when it was. */
  why: string | null
}

type Run = typeof spawnSync

const startupDir = (env: Env, file: string): string => (file.startsWith('.z') && env.ZDOTDIR ? env.ZDOTDIR : env.HOME || homedir()) // kehikot-storage: allow reads the person's shell startup files' times, never their contents

/** The startup files' times and the shell: what the kept environment was read under. */
export function startupStamp(env: Env): string {
  const times = STARTUP_FILES.map((file) => {
    try {
      return statSync(join(startupDir(env, file), file)).mtimeMs
    } catch {
      return 0
    }
  })
  return `${env.SHELL ?? ''}|${times.join(',')}`
}

let kept: { stamp: string; got: LoginEnv } | null = null

/** Forget the kept login environment (tests). */
export function forgetLoginEnv(): void {
  kept = null
}

/** The environment `env -0` printed: NUL-separated `NAME=value` pairs. */
export function parseEnv(out: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const pair of out.split('\0')) {
    const at = pair.indexOf('=')
    if (at > 0) env[pair.slice(0, at)] = pair.slice(at + 1)
  }
  return env
}

/** The person's login-shell environment, read once and again only when a startup file changed. */
export function loginEnv(env: Env = process.env, run: Run = spawnSync): LoginEnv {
  /* Off for the test suite, which never runs the person's own shell (`test/setup.ts`). */
  if (env.KEHIKOT_QUEUE_LOGIN_ENV === 'off' || process.env.KEHIKOT_QUEUE_LOGIN_ENV === 'off') return { env: null, why: null }
  const stamp = startupStamp(env)
  if (kept?.stamp === stamp) return kept.got
  const shell = env.SHELL && env.SHELL.startsWith('/') ? env.SHELL : '/bin/zsh'
  let got: LoginEnv
  try {
    const said = run(shell, ['-l', '-c', 'env -0'], { env: env as NodeJS.ProcessEnv, timeout: LOGIN_ENV_MS, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const read = said.status === 0 && typeof said.stdout === 'string' ? parseEnv(said.stdout) : {}
    got = read.PATH
      ? { env: read, why: null }
      : { env: null, why: `Queue could not read your login shell's environment (${shell} -l: ${said.error ? said.error.message : said.signal ? `stopped by ${said.signal}` : `exit ${said.status}`}), so this ran with Queue's own.` }
  } catch (error) {
    got = { env: null, why: `Queue could not read your login shell's environment (${error instanceof Error ? error.message : String(error)}), so this ran with Queue's own.` }
  }
  kept = { stamp, got }
  return got
}

/** What a shell sets about itself, never the person's setup: left out, so a run gets its own folder and depth. */
const SHELL_OWN = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])

/** `env` with the login shell's environment over it, where it could be read. */
export function withLogin(env: Env, login: LoginEnv): Env {
  if (!login.env) return env
  return { ...env, ...Object.fromEntries(Object.entries(login.env).filter(([name]) => !SHELL_OWN.has(name))) }
}

/** The files that pin a project's tool versions, for mise (and asdf's `.tool-versions`, which mise reads too). */
export const PIN_FILES = ['mise.toml', '.mise.toml', '.tool-versions'] as const

/** The pin file that governs `cwd`: in it or a folder above it, no higher than its repository's root. Null when none. */
export function pinnedIn(cwd: string): string | null {
  let at = cwd
  for (;;) {
    for (const file of PIN_FILES) if (existsSync(join(at, file))) return join(at, file)
    if (existsSync(join(at, '.git'))) return null
    const up = dirname(at)
    if (up === at) return null
    at = up
  }
}

/** Where `name` is found on `path` as an executable, or null. */
export function onPath(name: string, path: string | undefined): string | null {
  for (const dir of (path ?? '').split(delimiter)) {
    if (!dir) continue
    const file = join(dir, name)
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch {
      /* Not here. */
    }
  }
  return null
}

/** The command run through `mise exec --` when the project pins its tools and mise is on the PATH; else as given. */
export function withTools(argv: readonly string[], cwd: string, env: Env): { argv: string[]; said: string | null } {
  if (!argv.length || basename(argv[0]!) === 'mise') return { argv: [...argv], said: null }
  const pin = pinnedIn(cwd)
  const mise = pin ? onPath('mise', env.PATH) : null
  if (!pin || !mise) return { argv: [...argv], said: null }
  return { argv: [mise, 'exec', '--', ...argv], said: `Run through mise exec, since ${pin} pins this project's tools.` }
}

/** A program a shell said it could not find, from its words: zsh, bash, sh and env each say it their own way. */
export function notFoundIn(text: string): string | null {
  const patterns = [/command not found: ([^\s'"]+)/, /([^\s:'"]+): command not found/, /: \d+: ([^\s:'"]+): not found/, /env: '?([^\s:'"]+)'?: No such file or directory/]
  for (const pattern of patterns) {
    const found = pattern.exec(text)
    if (found) return found[1]!
  }
  return null
}

/**
 * Why a run failed, when it was the environment and not the work: a program not found (exit 127, or a shell saying so),
 * or vitest run without Node on the PATH (another runtime stood in, and the tests seemed broken). Null otherwise.
 */
export function missingToolSaid(code: number | null, tail: string, argv: readonly string[], path: string): string | null {
  if (code === 0 || code === null) return null
  const where = `the PATH it ran with: ${path || '(empty)'}`
  const named = notFoundIn(tail)
  if (code === 127 || named) {
    const tool = named ?? basename(argv[0] ?? 'the program')
    return `${tool} was not found on ${where}. If a version manager (mise, asdf) provides it, its shims are not on that PATH; pin the tool in the project (mise.toml or .tool-versions) or ask for the command as one line for your shell.`
  }
  if (/\bvitest\b/.test(`${argv.join(' ')}\n${tail}`) && !onPath('node', path)) {
    return `vitest ran without Node on ${where}, so another runtime stood in and its failures may not be the tests'. Make Node reachable (mise.toml or .tool-versions in the project) and run it again.`
  }
  return null
}
