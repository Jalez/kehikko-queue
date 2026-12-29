# Queue — a Kehikot module

One queue for heavy work every session on this computer asks for: test suites, builds, and other
resource-intensive commands (a big install, a migration, a long script). Several Claude Code
sessions, each in its own worktree, each running a whole suite or a build before a push or after a
fix, used to start at once and starve each other until timing-sensitive tests failed for no reason.
Now each run waits in Queue and starts when there is room; whoever asked waits for its own result.

- **Kinds of run.** `verify` is tests (the default, as before), `build` a build, `task` any other heavy
  command; `push` is a pre-push hook a person waits on, `review` a review round. A verify or push run is
  said as tests ("Tests failed: …"); a build, a task or a review by its label ("Failed: …"). `other`, the old name of
  `task`, is still taken. The protocol's run results know `push`, `verify`, `review` and `other`, so a
  build or a task is published to other modules as `other`.

- **When a run starts.** At most a few at once (Settings › Modules › Queue › *Runs at once*;
  automatic is one per six cores, 2 on a 12-core Mac). A run starts only while enough cores are free for
  it: two cores' worth for tests, builds, pushes and e2e tests, one for a typecheck, a task or a review,
  on top of the share of the computer kept free for you (*Keep free for you*, automatic: 15%). macOS
  cannot pin work to a core, so this is cores' worth of idle time across all cores, measured from
  `os.cpus()` between two looks a few seconds apart. Nothing new starts while macOS reports critical
  memory pressure; at a memory-pressure warning, only half of Runs at once start.
  The 1-minute load average is shown but decides nothing: on macOS it counts threads waiting on the
  disk, and stood far above the cores while the CPU was mostly idle. A run that has waited *Start
  anyway after* (10 minutes) starts as soon as a slot is free, oldest first, so nothing waits forever.
- **Who goes first.** A `push` (a pre-push hook a person is waiting on) before every other kind; first come first served within each. You can move a waiting run up, down or to the top,
  and cancel any run, on the page.
- **At a glance.** The top of the page is two tiles, each a number in words and a small live chart:
  Waiting (how many runs are in line right now, with the running as a second, dashed line; the last
  30 minutes) and Whole computer (every core as its own band, each its share of the whole computer, stacked
  to the total; "4.6 of 12 cores busy"; the dashed line where the share kept free for you begins; why the
  next run waits, "1 core free, needs 2"; measured every 2 s while the page is open; the last 5 minutes). The latest results are in the footer and the list, not a chart. A short container shows only these.
- **More as the container grows.** Narrow or short, one line per run, which opens its drawer (details,
  output, cancel). With room, each run's row with its kind, the jump into where it came from, its
  buttons and its output; roomier still, the session and epic it came from, the change or issue it is
  for, how long it waited and ran, and the machine's limits in words. It follows the container's own
  size, not the window's.
- **Space runs.** The runs spaces started in every project Kehikot knows, as it holds them (protocol
  2.168.0, `spaces.runs { everywhere: true }`; an older Kehikot gives the open project's), each labelled with its project: each one at work (its title, space, conversation and since when) and each
  start waiting for one of your limits (its place in line, title, why, such as "at-work limit full ·
  7 of 7", and since when), with Cancel. It is read again only when Kehikot says spaces changed, never
  on a clock, and Cancel is sent only when you press it. Nothing is shown when nothing runs or waits,
  or from a Kehikot too old to answer. Their chart over time is the third tile of the row at the top, beside Waiting and Whole computer (three across when wide, two with it under them, one per row narrow): at work (the area) and waiting (the dashed line) over the Whole computer chart's five minutes, with the at-work limit as a dashed rule. A point is recorded at each read and carried forward at the CPU sampler's tick while that runs; the chart has no clock of its own.
- **The Inbox, quietly.** Every run of the last day is in Kehikot's Inbox under its project and the
  place it was asked from, as low-priority news: waiting and running runs are working, and a run that
  ended is done, passed or failed. No result ever asks for your attention; whether it passed is in
  its line and on this page. Opening one from the Inbox shows that run here, with its output open.
- **Run results for other modules.** Each project's runs are published as the protocol's run results
  (2.27.0), so a module showing a change can show whether its checks pass, without either naming the other.
- **Your tools, as your terminal finds them.** A run gets your login shell's environment (read once, and again
  when a shell startup file changed), and runs through `mise exec --` where the project pins its tool versions
  (mise.toml or .tool-versions). A program not found, or vitest run without Node, is said with the tool
  and the PATH it ran with.
- **Pass or fail is the command's own.** The command runs as given, in the folder it was asked in,
  with the caller's environment less anything that looks like a secret, and its exit code passes
  through unchanged.

## From a shell or a git hook: `kehikot-queue`

```
kehikot-queue run --kind push --label "pre-push monorepo" --ref '!3907' -- bun run check
kehikot-queue run --kind build --label "vite build" -- bun run build
kehikot-queue run --kind task --label "install" -- bun install
kehikot-queue run --preflight 'test -d node_modules' -- bun test
kehikot-queue run --kind typecheck --session "$SESSION_ID" -- tsc --noEmit
kehikot-queue lease dev --port-range 5280-5299 -- bun run dev -- --port {port}
kehikot-queue wait r1a2b3c4
kehikot-queue cancel r1a2b3c4
kehikot-queue status
```

It queues the command, prints its place in the queue while it waits, prints the output as it runs,
and exits with the command's exit code. Ctrl-C cancels the run. **If Queue is not running** (or
cannot take the run), it runs the command right there and says so, so a hook never breaks.

`wait ID` waits on a run that is already queued (by an agent's `queue_run`, say) for as long as it
takes, prints its output and exits with its exit code. Ctrl-C only stops waiting. An agent runs it
as a background command, and its harness wakes it when the run ends.

**A folder that is not ready is said at once**, not after the wait: `--preflight 'LINE'` runs a quick
shell line in the folder first (at most 60 s) and refuses the run if it fails; a mise config file mise
does not trust refuses it too (`--no-checks` skips that); a `node_modules` missing or older than its
lockfile is said as "Would fail" and the run is queued anyway. A refused run is not run anywhere: the
CLI says why and exits 1. A run that fails within seconds with a known sign of a folder problem (an
untrusted mise config, a module not found, a program not found) says what to fix.

**A transparent stand-in for the command.** `run` reads no stdin, says its own lines on stderr only,
streams the command's output on stdout and exits with its code, so a shell guard can rewrite a heavy
command to it unchanged. Ctrl-C at a terminal, a SIGTERM (a tool's timeout) or a SIGHUP cancels a run
that is waiting; a CLI killed outright leaves a waiting run that the queue cancels when it notices.
Without `--label` it labels the run from the folder and the command (`app: bun run typecheck`). The
session that asks is `--session ID`, else `KEHIKOT_SESSION_ID`, else the agent CLI's own session
variable, and shows with the run on the page, in the footer and in `queue_status`, with its place in
line. Inside a queued run (`KEHIKOT_QUEUE_RUN` is set for it) `run` runs the command at once: a run
never waits behind itself.

**Guards: agents held to the queue without being asked.** Queue declares two guards in its manifest
(protocol 2.61.0), which the agent modules' hooks enforce for every session on a kehikko Queue is on,
subagents included. A typecheck, a test suite, browser tests, a build, an install, and the
package.json scripts named for them (`test*`, `typecheck`, `build`…) are rewritten to
`kehikot-queue run --guard -- sh -c '<the command>'`; dev servers (`vite`, `bun run dev`…) to
`kehikot-queue lease dev --guard -- sh -c '<the command>'`. With `--guard` the CLI decides per
project, from its package.json: a script whose own line is light, or a test run of one file, runs at
once and says nothing; the rest is queued as its kind. `KEHIKOT_DIRECT=1` in front of a command runs it
directly. Settings › Modules adds commands and scripts to queue, commands always run directly, or turns
the guards off.

**Queued without waiting: `--detach`.** A rewritten command waits in line, which can be many minutes,
and a shell tool that waits for its command to exit is blocked meanwhile (or times out and cancels the
run). `run --detach`, or `KEHIKOT_DETACH=1` in its environment, queues the run and returns at once: it
prints one line on stdout (`Queued as <id> (#3 in line). You'll be told in this session when it
finishes; read its output with queue_wait or queue_status id <id> …`) and exits 0. The run goes on
under Queue alone; nothing cancels it when the command ends. When it ends, Queue tells the asking
session in one line (`messages.notify`), by the place token in `--place` or `KEHIKOT_PLACE`. The guard's
template stays the waiting one, because an agent CLI that can run a command in the background (Claude
Code) is told when it exits and sees its output; an agent module whose shell tool cannot do that puts
`KEHIKOT_DETACH=1 KEHIKOT_PLACE=<the session's token>` in front of the rewritten command. Light work
under `--guard` still runs at once. Neither variable reaches the run's environment.

**Limits by kind.** Besides "Runs at once" and the CPU and memory guard, each kind has its own limit,
machine-wide, in Kehikot's Settings › Modules: e2e (Playwright) 1, typecheck 1, test suites 2, builds
1, other tasks 2. A run whose kind is full waits, and the next in line whose kind has room starts.

**Dev-server leases.** `lease dev -- COMMAND` runs a dev server in one of a few slots ("Dev servers at
once", default 3) on a free port of `--port-range` (default 5280-5299), given as `$PORT` and in place
of `{port}`. Queue starts it in a process group of its own and stops that group — by its pid, never by
name — when the command ends, when `--ttl` minutes run out (default 60), or when the agent session
that asked ends. Agents use `queue_lease` (released with `queue_cancel`). Leases show on the page,
with a Stop button.

Options: `--kind verify|typecheck|e2e|build|task|push|review` (default `verify`; `unit` and `playwright` say verify and e2e), `--session ID`, `--agent NAME`, `--label TEXT`, `--ref REF` (repeatable; `!3907`, `#12`,
`gh#12`), `--epic SLUG`, `--place TOKEN` (or `KEHIKOT_PLACE`: a session's Kehikot place, so the run
is filed under its epic), `--keep-env NAME` (keep a variable that looks like a secret, e.g. a token
a test needs), `--from TEXT` (who is asking, e.g. "pre-push hook").

**Install it** (once, your choice; it needs `bun`): link the script onto your PATH from wherever
Queue is on this computer —

```
# Installed by Kehikot:
ln -s "$HOME/Library/Application Support/Kehikot/installed/kehikot.queue/bin/kehikot-queue" ~/.local/bin/kehikot-queue
# Or from a checkout of this repository:
ln -s "$PWD/bin/kehikot-queue" ~/.local/bin/kehikot-queue
```

**A pre-push hook** that uses it is in [`hooks/pre-push`](hooks/pre-push). Nothing installs it for
you. Per repository:

```
cp hooks/pre-push <repo>/.git/hooks/pre-push && chmod +x <repo>/.git/hooks/pre-push
# then set CHECKS in it to that repository's own command
```

The hook still runs before the push goes out: git waits for it, it waits for the queue, and the push
goes out only when the checks pass. Without `kehikot-queue` on PATH the hook runs the checks directly.
The command gets no input (a pre-push hook's list of refs on stdin is not passed on).

## From an agent: the MCP door

- `queue_run` — `command` (an array of words, or one line for the person's login shell), `cwd`,
  `kind` (verify for tests, the default; build; task for anything else heavy), `label`, `ref`,
  `preflight` (a quick check run first), `checks: false` (skip the built-in ones); answers an id and a
  key at once, any "Would fail" lines, and the `kehikot-queue wait <id>` line to run as a background
  command. The session and epic come from the conversation's place (`?kehikot-place=` on the door's URL).
- `queue_status` — the queue, or one run. With `seen`, marks finished runs of yours as read.
- `queue_wait` — waits up to `timeout_seconds` (240, at most 1800) and answers passed or failed, the
  exit code, the times and the end of the output (more of it for a failure). With a `progressToken`
  and a client that takes server-sent events, it sends progress (where the run stands) every 15 s.

**When a run ends and nobody reads it** (`queue/reports.ts`), Queue asks Kehikot to tell the session
that asked, in one line: "Run "unit" failed (exit 1) after 2 min — in /work/x. …". Kehikot types it in
when the session is idle and the person lets messages wake sessions, so an agent can end its turn after
queueing and still hear the result. Only then:

- A report is held for a minute. The asking session reading the result in that time (`queue_wait`,
  `queue_status` with its id, `kehikot-queue wait`) takes it back, so a sub-agent that reads its own run
  puts nothing in its parent's conversation (they share one session). A wait that timed out, or whose
  caller went away before the result, read nothing.
- A result read in the run's log is said with `queue_status` and `seen: [ids]`; that takes it back too.
- Only the session that asked can read its report away. Another session looking at the run changes nothing.
- A report that was sent waits at Kehikot while the session works. Reading its result, or another run ending,
  takes it back (`messages.withdraw`, protocol 2.194.0), and what is still unread goes in one new line: "3 runs
  finished: 1 failed ("unit" r1); 2 passed (…)". So a session that stops working is told once, and only of
  what it has not read. A Kehikot older than that keeps each report it was sent.
- A run that ended more than half an hour before it could be told at all (Queue restarted, Kehikot was away)
  is dropped.
- `queue_cancel` — any run. Your own needs nothing more: those of this conversation's place, those a shell of this agent session asked for (the host says which session the place is; no argument can name one), or with the key. Anyone else's (another session's, a hook's, the person's) needs a `reason`, and is refused without one; the run keeps who cancelled it (session and place, as the host names them) and why, and the session that asked reads "Cancelled by session … in …: <reason>" in `queue_wait`, `queue_status` and its report. One rule for every caller (issue #60). `kehikot-queue cancel [--reason TEXT] ID` is the shell's side, under the same rule. Stopping a shell command that waits on a run cancels the run too; `--session` ties a shell run to the conversation.

`queue_run` and the CLI take `expect: 'fail'` (`--expect fail`) for a run meant to fail, a red test
written before the fix: its result is then said "failed as expected", or "passed, but it was expected
to fail". 0.6.0's `queue_seen` is gone with the Inbox asking about results; a session that still calls
it is told there is nothing to mark.

`/queue` (a skill) asks an agent to run this work's tests, a build or another heavy command through
the queue and report.

## Safety

This module runs commands, so its doors are strict. It never runs anything it was not asked to run.

- **The CLI's door** (`/api/queue/*`) answers only a program on this computer. Any `Origin` or
  `Sec-Fetch-Site` is refused, including this module's own page. It also needs the token in
  `<queue folder>/token`, a 0600 file only you can read.
- **The MCP door** (`/mcp`) answers only programs too. A POST from any page is refused before the
  protocol's doors see it.
- **Every door** refuses a `Host` that is not this machine's (DNS rebinding).
- **Cancelling and moving runs from the page** are the person's acts: they need the page's ticket.
- **The environment** a run gets is never written down or logged. It is held in memory until the
  run starts.

## Data

- `<project>/.kehikot/modules/queue/runs.json` (Root's, in a project Kehikot keeps as a tree of
  spaces): the project's runs as run results (the protocol's `runs.json`), with a `.gitignore` and
  `moved.json` (what moved in from the flat folder) beside it. Written only into a folder that is
  already a Kehikot project.
- `<project>/.kehikot/queue/runs.json`: the same, before the project moved to the tree of spaces;
  kept after the move, untouched, for the person to remove.
- `~/Library/Application Support/Kehikot/queue/` on macOS, `$XDG_DATA_HOME/kehikot/queue/` (default
  `~/.local/share/kehikot/queue/`) elsewhere, or `KEHIKOT_QUEUE_DIR`. A Linux install from 0.4.0 or
  earlier keeps using `$XDG_DATA_HOME/Kehikot/queue/` (capital K; default `~/.local/share`) where it
  already is; nothing is moved. This computer's:
  - `runs.json`: the queue and the finished runs, without environments.
  - `settings.json`: capacity.
  - `token`: the CLI's token.
  - `logs/<id>.log`: output, capped at 8 MB (head and tail kept).
  - `exit/<id>`: exit codes.

  Finished runs and their logs go after 7 days, or beyond the newest 300.

A run that is **running** when Queue stops (an update restarts it) carries on in its own process
group, and is picked up again at the next start with its exit code. A run still **waiting** then
keeps its place in line, whoever asked: its environment was only in memory and is never written
down, so it is given this module's own (the person's login environment, less secrets), as an agent's
run always is. A CLI still waiting on it follows it in the Queue that came back.

**An app restart can wait for the queue.** When Kehikot restarts to update, it asks Queue to hold
the restart behind the runs ahead of it (protocol 2.110.0, `work.queue` `hold`). It shows here as a
run of its own, "app restart": the runs ahead go first, nothing behind it starts (the restart would
cut it off), and when nothing is running it tells Kehikot to go. Cancel it here and Kehikot does not
restart. Nothing running or waiting: Kehikot restarts at once. Its line, and the line of every run
behind it, names the runs it waits for, so whoever reads it knows what to cancel.
It waits for running runs at most 20 minutes, then goes anyway: what is still running carries on
through the restart in its own process group. A restart held from before Kehikot last restarted is
dropped when Queue starts again, saying the version Kehikot is already on.

**Nothing waits on a sleeping run.** A run whose processes have used almost no CPU, and that has written no output, for the idle
threshold (5 minutes) frees its slot by itself, whatever waits for it: it is stopped with its process
group, says "Stopped: idle in its slot for N min", and its session is told.

**Nor on one that never ends.** Every kind has a time limit (tests and builds an hour, a typecheck
half an hour, e2e tests an hour and a half, a task three hours). A run past it is marked "Over its
time limit" here, in `queue_status` and in the Inbox, and stopped five minutes later; its session is told.

## Development

```
bun run typecheck
bun run build && bun run start   # the built page, as Kehikot runs an installed copy
bun run stub                     # look at it, framed, without Kehikot
```

How it is built and the rules a change keeps: [CLAUDE.md](CLAUDE.md).

### Opting one checkout into Bee browser tests

Disabled by default. In the machine Queue directory (on macOS, `~/Library/Application Support/Kehikot/queue`),
the operator can provision a private `bee/` directory outside the checkout:

- `project` contains the absolute physical path of the approved Jalez/kehikko checkout on one line.
- `kehikko-browser` is an executable trusted by the operator, never a link into a job.
  Install a reviewed copy of the host's `dev/bee-browser-tests.sh` under that name with its reviewed
  `bee.sh` alongside it, or an equivalent fixed runner. Protect the directory and both files from job writes.
  The runner gets a single full SHA, system PATH and HOME, starts in Queue's directory, and must fetch that
  exact commit from the fixed repository on Bee, stream logs and exit with the test status. It must enforce
  its own remote timeout and concurrency limit if the connection drops. Only approve trusted code for this runner.

Use `queue_run` with `{"recipe":"kehikko-browser","sha":"<40 lowercase hex digits>","cwd":"<approved root>"}`.
Omit command and preflight. Queue checks clean HEAD, origin and reachability from a local origin tracking
branch at submission and start. Tracking refs can be stale. The runner's fetch is authoritative.
No workspace files or caller environment are forwarded. Other jobs keep their local behavior.

One Bee dispatcher can run alongside full local slots. Restart barriers cover both. Read the usual
queue_status, queue_wait and log. queue_cancel stops the local process group. A remote process may
survive disconnection or cancellation, so check Bee before retrying. Queue never retries or switches
to local execution. A module restart cancels pending Bee requests to avoid replaying an uncertain dispatch.
