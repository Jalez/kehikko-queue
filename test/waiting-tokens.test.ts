import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { guardDecision, type PlacedGuard } from 'kehikot-module-protocol'

import { refusalFor, waitsIn } from '../bin/waiting.ts'
import { guardSettingsOf, guardsFor } from '../queue/guards.ts'

/* Jalez/kehikko#692: the guard judges what RUNS (its tokens), never text written into a file or handed over as data. */

const CLI = join(import.meta.dir, '..', 'bin', 'kehikot-queue')
const sh = (line: string) => refusalFor(['sh', '-c', line])

describe('text that only mentions load or watch is no wait', () => {
  const prose = 'The page should load fast.\nwatch the load go down\nuntil it is done\nuptime is a word here\nsleep is for the weak\nwhile true; do sleep 60; done\ncat /proc/loadavg'
  test('the commands from the issue: a heredoc writing prose, then gh issue create --body-file', () => {
    for (const line of [
      `cd /tmp/job && cat > multiparent.md <<'EOF'\n${prose}\nEOF\ngh issue create --repo Jalez/kehikko --title "Multi parent" --body-file multiparent.md`,
      `mkdir -p ~/.claude/skills/kehikot-root && cat > ~/.claude/skills/kehikot-root/SKILL.md <<'EOF'\n${prose}\nEOF\ncat > ~/.claude/memory.md <<'EOF'\n${prose}\nEOF\ncat > ~/.claude/other.md <<EOF\n${prose}\nEOF`,
      `gh issue create --title "t" --body-file - <<'EOF'\n${prose}\nEOF`,
      'gh issue create --title "load and watch" --body-file multiparent.md',
    ]) expect([line, sh(line)]).toEqual([line, null])
  })
  test('quoted arguments and --body text are data', () => {
    for (const line of [
      'gh issue create --title "sleep" --body "watch the load; uptime; while true; do sleep 1; done"',
      "git commit -m 'sleep 60 and uptime'",
      'echo "cat /proc/loadavg"',
      "gh pr create --body 'until the load drops, watch it'",
      'printf "%s\\n" "sysctl -n vm.loadavg" > notes.txt',
    ]) expect([line, sh(line)]).toEqual([line, null])
  })
})

describe('what runs is still refused', () => {
  test('sleep, uptime, the load files, loops, watch and watch flags', () => {
    for (const line of [
      'sleep 5',
      'git status\nsleep 30',
      'uptime',
      'cat /proc/loadavg',
      'head -1 /proc/loadavg',
      'sysctl vm.loadavg',
      'sysctl -n vm.loadavg',
      'while true; do git fetch; sleep 5; done',
      'while [ -f /tmp/lock ]; do sleep 1; done',
      'for i in 1 2 3; do sleep 2; done',
      'if true; then uptime; fi',
      'until curl -sf localhost:3000; do :; done',
      'watch -n 5 ls',
      'tsc --watch',
      'bash <<EOF\nsleep 60\nEOF',
      "cat <<'EOF' | sh\nuptime\nEOF",
      'echo $(sleep 5)',
    ]) expect([line, sh(line) !== null]).toEqual([line, true])
  })
  test('a `do` or `then` in front of the command does not hide it', () => {
    expect(waitsIn('do sleep 5')?.word).toBe('sleep')
    expect(waitsIn('then uptime')?.word).toBe('uptime')
  })
})

describe('the refusal names the match and where', () => {
  test('the word, the command and its place in the line', () => {
    const said = sh('git status\nsleep 30\nls')!
    expect(said).toContain('Matched "sleep"')
    expect(said).toContain('`sleep 30`')
    expect(said).toContain('command 2 of 3')
    expect(said).toContain('call watch with about.ref')
  })
  test('a load file, a watch flag, a loop and a nested shell', () => {
    expect(sh('cat /proc/loadavg')).toContain('Matched "/proc/loadavg"')
    expect(sh('vitest --watch')).toContain('Matched "--watch"')
    expect(sh('while [ -f lock ]; do :; done')).toContain('Matched "while"')
    const nested = sh("bash -c 'ls; sleep 5'")!
    expect(nested).toContain('inside bash -c')
    expect(nested).toContain('command 2 of 2')
  })
  test('a program with its arguments is the one command it is', () => {
    expect(refusalFor(['sleep', '5'])).toContain('Matched "sleep" in `sleep 5` (the command itself)')
  })
})

describe('end to end through the guard\'s rewrite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-tokens-'))
  const gh = join(dir, 'gh')
  /* A stand-in `gh`: echoes what it read on stdin and its arguments, and exits 3. */
  writeFileSync(gh, '#!/bin/sh\ncat\necho "args: $*"\nexit 3\n')
  chmodSync(gh, 0o755)
  const placed: PlacedGuard[] = guardsFor(CLI, guardSettingsOf({})).map((guard) => ({ module: 'kehikot.queue', name: 'Queue', guard }))

  async function through(line: string) {
    const said = guardDecision(placed, line, { env: {} })
    expect(said.action).toBe('rewrite')
    if (said.action !== 'rewrite') throw new Error('not rewritten')
    const child = Bun.spawn(['sh', '-c', said.command], { env: { PATH: `${dir}${delimiter}${process.env.PATH}`, HOME: dir, KEHIKOT_ORIGINS: 'http://127.0.0.1:9', KEHIKOT_QUEUE_PATIENCE: '0' }, stdout: 'pipe', stderr: 'pipe', cwd: dir })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    return { out, err, code }
  }

  test('a here-document body that only talks of waiting is data: the guard leaves the line alone', () => {
    /* Since protocol 2.154.1 (Jalez/kehikko#567) the guard reads a here-document's body as data, so the prefilter
       no longer matches and the line runs as written, never rewritten through the CLI. */
    const body = 'We should watch the load.\nuntil it passes\nsleep 5 would be wrong'
    expect(guardDecision(placed, `gh issue create --title "T" --body-file - <<'EOF'\n${body}\nEOF`, { env: {} }).action).toBe('pass')
  })
  test('a real sleep in the same line is refused, with its match named', async () => {
    const refused = await through('gh issue list\nsleep 30')
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('Not queued')
    expect(refused.err).toContain('Matched "sleep"')
    expect(refused.err).toContain('command 2 of 2')
    expect(refused.out).not.toContain('args:')
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
})
