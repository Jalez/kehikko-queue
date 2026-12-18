# Queue — notes for agents

A Kehikot module: a program with its own server, page and MCP door that a
Kehikot host frames in a container. The whole guide is
[Building a module](https://github.com/Jalez/kehikko-protocol/blob/main/docs/building-a-module.md);
what follows is how THIS repository is built, and the rules a change here keeps.

## Behaviour is tested end to end

- What the module does is tested by end-to-end scenarios against the real module. There are no unit or
  integration tests: new behaviour comes with its scenario.
- The use cases are `docs/use-cases.md` (`UC-QUEUE-n`; an id is for good). The scenarios are
  `behaviour/*.feature`, hand-written Gherkin, each tagged with the use cases it walks; their sentences are bound in
  `behaviour/steps.ts` and played by the protocol's runner (`runFeatures`, `behaviour/features.test.ts`) against the
  real module served as `serve.ts` serves it (`behaviour/world.ts`), in a temporary machine folder and project
  (`behaviour/machine.ts`, preloaded by `bunfig.toml`). Where a scenario needs Kehikot (Space runs, a result told to
  its session, a held app restart) it plays against the protocol's stand-in Kehikot (`fakeKehikot`,
  `behaviour/steps-kehikot.ts`), held to Queue's manifest. A use case no scenario walks is in `behaviour/uncovered.json`,
  which only shrinks. `bun run test` runs them; CI runs them with `bun test`.
- There is no `test/` folder: CI runs the typecheck, the scenarios, the checks (`check:rows`, the shared module-ci's
  health, door and serving checks), the build and the visual shots.

## Where things are

| | |
|---|---|
| `manifest.ts` | Who the module is. `DECLARED`; the version is package.json's. |
| `queue/schedule.ts` | When a run starts: capacity, the busy guard (`heldBy`), starvation bound, priority, the person's moves. Pure. |
| `queue/busy.ts`, `queue/sample.ts` | How busy the machine is: the ONE measure (`measure`: each core and the whole computer from two looks at `os.cpus()`, pure), free cores (`freeCores`: idle cores' worth less the share kept free), macOS memory pressure (`sysctl kern.memorystatus_vm_pressure_level`, read in the background), and what holds a new run (`heldBy`, pure: "1 core free, needs 2"). One `Sampler` per process (`SAMPLER` in `settings.ts`): the start decision and the page's Whole computer chart read the same looks; it looks every `SAMPLE_MS` only while a page follows the queue. A run's weight is its kind (`CORES_NEEDED`, `queue/kinds.ts`). The load average is said, never decided by: on macOS it counts disk waits. |
| `queue/queue.ts` | The queue: runs, their states, what is kept on disk, picking up running runs after a restart. |
| `queue/runner.ts` | Spawning in its own process group, the exit-file wrapper, logs (capped), cancel. |
| `queue/cli-door.ts` | The CLI's door and the fence in front of `/mcp` (a `before`: it needs the headers). |
| `queue/env.ts`, `queue/asks.ts` | What of a caller's environment a run gets; what a caller may ask. |
| `queue/settings.ts`, `queue/load.ts`, `queue/machine.ts` | Capacity settings (Settings › Modules), answered from memory (`valuesOf`); the CPU rule in ONE unit everywhere — the percent of the computer kept free for the person (`idle_above`, the key kept from when it was the idle share new runs waited for, so a value the person set carries over; `idleLimitSaid`), drawn as the dashed line on the Whole computer chart; the old `load`/`load_above` are dropped once (`migrateValues`); the CLI token. Pressing a chart opens its setting (`settings.open`, protocol 2.90.0). The machine folder is spelled in `bin/kehikot-queue.ts` (`machineDir`, `queueDir`), which imports only node's own modules; `queue/machine.ts` re-exports it. |
| `doors.ts` | `/healthz`, `/mcp` (queue_run/status/wait/cancel), the page's `/api/*`, the settings door. |
| `queue/origin.ts`, `queue/origin-find.ts` | Where a run came from (kept on the run, no environment) and what the jump-into button does with it (`view.goto`, with `project` and `show` since protocol 2.28.0; `declares.navigates`). |
| `store.ts` | The only write into a project: run results, `.kehikot/queue/runs.json`. |
| `bin/kehikot-queue(.ts)`, `hooks/pre-push` | The CLI for shells and hooks; the hook snippet. While Queue is away, what it runs here takes a slot of `bin/local-slots.ts` first (a file-lock semaphore in the queue folder, sized by Queue's own rule, taken in ticket order, woken by `fs.watch`, never a timer). What a run finds (#793): `bin/tool-env.ts` gives it the person's login-shell environment (` -l -c 'env -0'`, kept per process, read again when a shell startup file's time changed), runs it through `mise exec --` where the repository pins its tools, and names a missing tool and the PATH on a failure; Queue's server and the CLI's own runs alike. `KEHIKOT_QUEUE_LOGIN_ENV=off` keeps it off. |
| `src/app.tsx`, `src/inbox.ts`, `src/header.ts` | The page, the Inbox items, the header switch. |
| `src/space-runs.ts`, `src/components/space-runs.tsx` | Space runs (protocol 2.161.0; every project, 2.168.0): the runs spaces started in EVERY project the host knows (machine-wide, as the row's other charts), each labelled with its project, at work and waiting, read from the host (`spaces.runs { everywhere: true }`, `spaces:read`) once and then ONLY on `CONTENT_SPACES_EVERYWHERE` (or an older host's `CONTENT_SPACES`) news (`useNews`), never on a clock. Cancel sends `spaces.unqueue` (`spaces:links`) on the person's press only. The host is the one writer; Queue keeps none of it. Every answer is checked against the protocol's schema; an older host's answer draws nothing. The chart of them over time (`SpaceRunsTile`, the third tile of `Glance`'s row; `tileLayout(width, 3)`, `THREE_FROM`; points `spaceRunsKept`/`spaceRunsCarried`) takes a point per read and carries it at the CPU sampler's tick; no limit line, each project's own limit is in its tooltip (`limitsSaid`): no clock, no request of its own. |
| `src/components/axis.tsx` | The glance charts' axes: the time labels' reserved height (`TIME_AXIS`), the first time anchored at its start and the last at its end (`EdgeTick`), values on one line (`ValueTick`). `visual/shoot.mjs` measures every drawn label inside its chart and clear of the others (`axisLabelsWrong`) at every width, light and dark. |
| `src/glance.ts`, `src/components/glance.tsx`, `src/use-box.ts` | What the page says at a glance and how much more it shows at each container size (`levelOf`, pure); the two tiles (Waiting, Load) and their charts (shadcn's chart, `src/components/ui/chart.tsx`); the container's measured size. |
| `queue/guards.ts`, `bin/guard-plan.ts` | The guards the manifest declares (protocol 2.61.0) from the settings; what `--guard` does with a rewritten command in its project (heavy → queued as its kind, light → at once). |
| `queue/service.ts` | The `work.queue` service it provides (protocol 2.81.0, `services` in the served manifest): its run line per kind of work, its CLI, `queue_run`, the direct escape and the marks of its own runs. What a consumer says about the queue is built from this alone. |
| `bin/waiting.ts` | Commands that wait (sleep, watch, until/while loops, reads of the load, watch flags): refused by `queue_run`, the CLI door and the CLI itself with one sentence, and by the `waiting` deny guard in `queue/guards.ts` in the agents' hooks (issue #48). Names programs, never substrings (`watch.test.ts` passes). |
| `queue/feed.ts`, `live.ts` | The queue as deltas against a token (`Feed`): the queue stream (`/api/runs/events`) CARRIES them — the whole queue and the CPU points as it opens, then each change (`queuePushes` in `doors.ts`) and each new CPU point — so the page never reads on news or on a clock (`heard` in `src/wire/api.ts`; never a page request or a `setInterval` on news). `/api/runs?since=` is read only to recover from a delta that cannot be applied; `/api/act` answers an act the same way. Never send the whole list on an event. |
| `queue/idle.ts` | A running run whose process tree uses almost no CPU and that writes no output for minutes frees its slot (output on stdout or stderr is activity: a run streaming another machine's work is not idle): stopped with its process group, "Stopped: idle in its slot for N min", its session told (issue #60). Nothing waits on a sleeping run. |
| `queue/overtime.ts` | A run past its kind's time limit (`TIME_LIMITS_MS`) is flagged (`over` on its view: page, `queue_status`, Inbox) and stopped `OVER_GRACE_MS` later, its session told; a run that works but never ends is not idle, so this frees it. A held app restart found when the host started this module after an app restart (`restartOf`) is dropped (`staleHoldSaid`). The restart barrier itself waits for running runs only `RESTART_WAIT_MS` (`queue/schedule.ts`), then goes; what runs carries on through it (issue #85). |
| `queue/leases.ts` | Dev-server leases: a free port, the server in its own group, stopped by pid on release, TTL, holder or session gone. |
| `queue/kinds.ts`, `queue/who.ts` | The kinds, their other words and their per-kind limits (`LIMITED`, `LIMIT_DEFAULTS`); who asked, in a few words. Pure. |
| `queue/preflight.ts` | Is the folder ready, when a run is asked for: the asker's `preflight`, the mise trust and `node_modules` checks, and the signature of a fast failure. |
| `queue/expect.ts` | What the asker said a run should come to. |
| `serve.ts`, `build.ts` | The built page on Bun (ready-built); Vite in a checkout. Both take `isOurs` from `doors.ts`: add a path there, never in one of them. |

## The rules

- **Storage.** A project's data lives only under `<project>/.kehikot/<folder>/`,
  built with the protocol's `moduleDir`/`moduleFile` in `store.ts`. No `data/`
  folder, nothing under the home folder, nothing beside the code.
  Kehikot's `check:storage` fails on it.
- **The tree of spaces.** Runs are the whole project's, so once the host has moved
  a project to the tree (`projectOnTree`) they are Root's, `.kehikot/modules/queue/`
  (the protocol's `rootModuleSpace`, in `publish`). The flat `.kehikot/queue/` moves in
  once and whole, switched by `moved.json`, the old folder kept.
- **The header is the host's to draw.** Declare items (`src/header.ts`), handle
  presses in one handler, own all the state, and declare the whole list again on
  every change. It is one row at 380, 280 and 200 pixels: short labels (`LABEL_FIT`).
- **A module's strings are text.** Labels, notes and reasons are drawn as text,
  never as markup or links.
- **Page-only writes.** Every write to the page's `/api` carries the page's ticket
  (`refuseTicket`).
- **This module runs commands.** Only what a caller asked, as an argv. The CLI door and `/mcp`
  answer programs only (no `Origin`, no `Sec-Fetch-Site`), the CLI door only with the 0600 token.
  Never log or write down a run's environment. Never widen these.
- **Code runs under Node (Vite) and Bun (`serve.ts`).** Use `node:` APIs on the server, never `Bun.*`.
- **Agents never press what is a person's.** `agents: true` goes only on a
  harmless switch, toggle or jump; never on a run that writes, sends or
  deletes, never on a `confirm` run.
- **The Inbox is one record.** Report the runs with `host.activity(items)`,
  whole, every time it changes; keep no list of notices of your own. No result
  needs the person (issue #19): never `attention`, every item `low`.
- **Small first.** The page fits at 200, 280 and 380 pixels wide and a short
  container. A short one shows only the glance; more comes with room (`levelOf`
  from the container's measured size, never the window). Every chart has its
  numbers in words beside it and its sentence as its label.
- **Ask only for what is called.** Each method needs its capability in
  `declares.uses`; nothing else goes there.
- **Kehikot says when it and the module do not fit.** Write no code for this.
  From protocol 2.22.0 Kehikot compares the manifest (`declares.uses`, the
  declarations, the protocol range) with its own protocol, and draws "<Module>
  needs a newer Kehikot" or "<Module> needs an update" in the container, with
  the button that fixes it. Keep `declares.uses` true, and the notice will be
  too. A call the host is too old for comes back `host-too-old`; you may show
  `FIT_SAYS.tooOld(since)` beside the control, after
  `hostTooOld(error)` (`kehikot-module-protocol/client`).
- **Plain language.** Every sentence a person reads says what happened and
  what to do, in their words: no ids, codes or stack traces.

## Working on it

```
bun run typecheck               # before every commit
bun run test                    # the scenarios in behaviour/, end to end
bun run check:door              # what the MCP door says about its tools
bun run check:parts             # how the module follows the parts of an epic
bun run check:rows              # the header and footer in kehikot.rows.json follow the rule
bun run stub                    # look at it, framed, without Kehikot
```

New behaviour comes with its end-to-end scenario. Starting `./run.sh` or `bun run dev` from a checkout
registers that checkout with Kehikot on this computer when nothing else is
registered under the id; `bun run stub` never does.

## Releasing

Kehikot installs and updates this module from its GitHub releases, not from `main`.
Nobody tags by hand: merging the version bump is the release.

1. Bump `version` in `package.json` (semver). It is the only place the version
   is written: the manifest reads it.
2. Write `notes/<version>.md`: what a person notices (see `notes/README.md`).
3. Open a PR with both; merge it.
4. On that push to `main`, `.github/workflows/release.yml` (the shared
   `module-release.yml` in Jalez/kehikko-desktop) sees that `package.json`'s
   version is newer than the latest `v*` tag and that the notes exist, creates
   the annotated tag `v<version>` on the merge commit, checks the notes,
   typechecks and tests, then publishes the release "Queue <version>" in the
   same run. A push that keeps the version releases nothing; a newer version
   without notes fails the run. If a check fails nothing is published: fix it
   in a PR with a newer version.
