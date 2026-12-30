import { execFileSync } from 'node:child_process'
import { accessSync, constants, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'

export const recipe = 'kehikko-browser'
export const beeEnv = () => ({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: homedir() })

/** The machine owns the executable. Never resolve a program from the checkout. */
export function beeCommand(dir: string, cwd: string, sha: unknown): [string, string] {
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw new Error('Bee requires a full lowercase pushed commit SHA.')
  const base = join(dir, 'bee')
  const runner = join(base, recipe)
  const project = realpathSync(cwd)
  try {
    if (readFileSync(join(base, 'project'), 'utf8').trim() !== project ||
        realpathSync(runner) !== runner || runner.startsWith(project + sep) ||
        !lstatSync(runner).isFile()) throw new Error()
    accessSync(runner, constants.X_OK)
  } catch {
    throw new Error('Bee is not approved for this project or its trusted runner is missing or not executable.')
  }
  const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: project, timeout: 3000, env: { ...beeEnv(), GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
  if (git('rev-parse', '--show-toplevel') !== project ||
      !/^(https:\/\/github\.com\/|git@github\.com:)Jalez\/kehikko(\.git)?$/.test(git('config', '--local', '--get-all', 'remote.origin.url')))
    throw new Error('Bee requires the approved Jalez/kehikko origin.')
  if (git('rev-parse', 'HEAD') !== sha || git('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'))
    throw new Error('Bee requires clean HEAD at the requested SHA.')
  if (!git('for-each-ref', '--count=1', '--contains', sha, 'refs/remotes/origin/'))
    throw new Error('Bee requires a pushed commit reachable from an origin tracking branch.')
  return [runner, sha]
}
