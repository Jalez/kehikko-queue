import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'

import { KEHIKOT_DIR, moduleDir, type RunResult } from 'kehikot-module-protocol'
import { adoptRootFolder, projectOnTree, writeRuns } from 'kehikot-module-protocol/serve'

import { ID } from './manifest.ts'

/**
 * The only thing this module writes into a project: the runs it holds for that project, published as
 * the protocol's run results (2.27.0), `<project>/.kehikot/queue/runs.json`, so any module showing a
 * change or an issue can show whether its tests pass without knowing this module exists. Everything
 * else — the queue itself, the logs — is machine state (`queue/machine.ts`).
 *
 * Written only into a folder that is already a Kehikot project (it has `.kehikot/`): a run from a
 * folder nobody opened in Kehikot is still run, it only has nowhere to be shown. The folder gets a
 * `.gitignore` of its own, because a run result is this machine's news and not the project's history.
 *
 * Runs are the whole project's, so once the host has moved the project's `.kehikot` to the tree of
 * spaces (`projectOnTree`) they are Root's: `.kehikot/modules/queue/`. The flat folder moves there on
 * the first publish after that, once and whole (`adoptRootFolder`, switched by `moved.json`), and is
 * kept untouched for the person to remove (`rootSpace`).
 */
export const RUNS_IGNORE = '# Runs queued on this computer: not the project\'s history.\nruns.json\nruns.json.*\n'

export function isProject(path: string | null | undefined): path is string {
  if (typeof path !== 'string' || !isAbsolute(path)) return false
  try {
    return statSync(join(path, KEHIKOT_DIR)).isDirectory()
  } catch {
    return false
  }
}

/**
 * The Kehikot project a working folder belongs to: the folder itself, or the main checkout of the
 * git repository it is a worktree or a subfolder of, when that is a project. Null for none.
 */
export function projectOf(cwd: string): string | null {
  let real: string
  try {
    real = realpathSync(cwd)
  } catch {
    return null
  }
  /* Up the folders, as far as the first that holds a repository: a subfolder of a project is in it. */
  let at = real
  for (; ; at = dirname(at)) {
    if (isProject(at)) return at
    if (existsSync(join(at, '.git')) || dirname(at) === at) break
  }
  /*
   * A worktree elsewhere: its main checkout, by the repository's common folder. Asked before the
   * folders above the work tree, where a `.kehikot/` left in a home folder once opened in Kehikot
   * would otherwise take the runs of every worktree under it. Git is asked only here, so a project
   * found inside the work tree never waits on it.
   */
  if (dirname(at) !== at) {
    const asked = spawnSync('git', ['-C', real, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
    const [top, common] = asked.status === 0 ? (asked.stdout ?? '').trim().split('\n') : []
    const main = top === at && common?.endsWith('/.git') ? dirname(common) : null
    if (isProject(main)) return main
  }
  /* The rest of the way up: a repository inside a project's folder (a submodule, a clone) is in it. */
  while (dirname(at) !== at) {
    at = dirname(at)
    if (isProject(at)) return at
  }
  return null
}

/** Publish one project's runs, whole. Never throws: a project that cannot be written is said, not fatal. */
export function publish(projectPath: string, runs: readonly RunResult[]): string | null {
  try {
    if (!isProject(projectPath)) return null
    const space = rootSpace(projectPath)
    if (typeof space === 'string') return space
    writeRuns(projectPath, ID, runs, space ? { space } : {})
    const dir = moduleDir(projectPath, ID, space)
    const ignore = dir ? join(dir, '.gitignore') : null
    if (ignore && (!existsSync(ignore) || readFileSync(ignore, 'utf8') !== RUNS_IGNORE)) writeFileSync(ignore, RUNS_IGNORE)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * Where this module's folder is in a project: Root's in the tree (`[]`) once the host has moved the project,
 * the flat folder before that (`undefined`), or why the flat folder could not be moved in (nothing is written).
 */
export function rootSpace(projectPath: string): [] | undefined | string {
  if (!projectOnTree(projectPath)) return undefined
  const adopted = adoptRootFolder(projectPath, ID)
  return adopted.outcome === 'refused' ? adopted.why : []
}

