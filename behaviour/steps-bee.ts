import { execFileSync } from 'node:child_process'
import { readRuns } from 'kehikot-module-protocol/serve'
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineSteps } from 'kehikot-module-protocol/testing/gherkin'
import { MACHINE_ENV } from './machine.ts'
import type { QueueWorld } from './world.ts'

function git(w: QueueWorld, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Example', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: w.project, encoding: 'utf8' }).trim()
}

export const beeSteps = defineSteps<QueueWorld>((define) => {
  define('the machine approves a fake Bee runner for the clean project', (w) => {
    git(w, 'init', '-q')
    git(w, 'remote', 'add', 'origin', 'https://github.com/Jalez/kehikko.git')
    w.write('.gitignore', '.kehikot/\n')
    git(w, 'add', '.gitignore')
    git(w, 'commit', '-qm', 'fixture')
    git(w, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    const dir = join(MACHINE_ENV.KEHIKOT_QUEUE_DIR, 'bee')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'project'), w.project)
    writeFileSync(join(dir, 'kehikko-browser'), `#!/bin/sh
[ "$#" = 1 ] && [ "$1" = "${git(w, 'rev-parse', 'HEAD')}" ] && [ -z "$KEHIKOT_QUEUE_RUN" ] || exit 99
echo 'fake runner received only the commit'
if mkdir bee/first 2>/dev/null; then sleep 60; fi
if mkdir bee/second 2>/dev/null; then exit 17; fi
exit 125
`, { mode: 0o700 })
  })

  define('the agent requests Bee as {string}', async (w, label) => {
    const said = await w.queue('', label as string, { command: undefined, recipe: 'kehikko-browser', sha: git(w, 'rev-parse', 'HEAD') })
    if (said.refused) throw new Error(said.text)
    if (label === 'first') {
      const deadline = Date.now() + 10000
      while (!existsSync(join(MACHINE_ENV.KEHIKOT_QUEUE_DIR, 'bee', 'first'))) {
        if (Date.now() > deadline) throw new Error((await w.status('first')).text)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
  })

  define('the project records the lost run without a verdict and the failed run with its exit', (w) => {
    const runs = readRuns(w.project)
    const result = (label: string) => runs.find((run) => run.id === w.id(label))
    const lost = result('disconnected')
    const failed = result('second')
    if (lost?.state !== 'cancelled' || lost.exit !== null ||
        failed?.state !== 'failed' || failed.exit !== 17) throw new Error(JSON.stringify(runs))
  })

  define('Bee refuses non-executable runners, shell text, bad refs, unpushed commits and dirty projects', async (w) => {
    const ask = async (why: string, extra = {}) => {
      const said = await w.tool('queue_run', { recipe: 'kehikko-browser', cwd: w.project, sha: git(w, 'rev-parse', 'HEAD'), ...extra })
      if (!said.refused || !said.text.includes(why)) throw new Error(said.text)
    }
    await ask('without command', { command: 'true' })
    await ask('full lowercase', { sha: 'main' })
    const runner = join(MACHINE_ENV.KEHIKOT_QUEUE_DIR, 'bee', 'kehikko-browser')
    chmodSync(runner, 0o600)
    await ask('not executable')
    chmodSync(runner, 0o700)
    git(w, 'commit', '-qm', 'local', '--allow-empty')
    await ask('pushed commit')
    w.write('private', 'local only')
    await ask('clean HEAD')
  })
})
