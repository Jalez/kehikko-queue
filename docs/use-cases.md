# What Queue is for

> **Draft for the person to review.** An agent wrote this list from the README, CLAUDE.md, the MCP door
> (`doors.ts`), the CLI (`bin/`), the hook and the page; nothing in it has been decided yet. Reword, merge, split or
> strike a line.

The use cases, in the person's words, and the ones an agent has. An id is for good: reword a line freely, never reuse
or rename its id. Each is covered by at least one scenario in `behaviour/*.feature`, or is in
`behaviour/uncovered.json`, which only shrinks. "Covered" means a scenario walks the use case, not that every word of
the line is tested.

## Running work

- **UC-QUEUE-1** An agent puts heavy work in the queue with `queue_run` and is answered at once: the run's id, its key and the line that waits for it.
- **UC-QUEUE-2** An agent waits for its run (`queue_wait`, or `kehikot-queue wait` as a background command) and reads passed or failed, the exit code and the end of the output.
- **UC-QUEUE-3** From a shell or a git hook, `kehikot-queue run` waits its turn, prints the command's output and exits with the command's own code.
- **UC-QUEUE-4** When Queue is not running, `kehikot-queue run` runs the command right there and says so, so a hook never breaks.
- **UC-QUEUE-5** `kehikot-queue run --detach` queues the run and returns at once with its id; the run goes on under Queue.
- **UC-QUEUE-6** A run meant to fail (a red test written before the fix) is said "failed as expected", or "passed, but it was expected to fail".
- **UC-QUEUE-7** A folder that is not ready is said at once: a failing preflight refuses the run before it waits.
- **UC-QUEUE-8** A command that only sleeps, polls or reads the load is refused with one sentence and not queued.

## When a run starts

- **UC-QUEUE-9** A run starts when there is room (runs at once, each kind's limit, the share of the computer kept free for me), and a waiting run says its place and why it waits.
- **UC-QUEUE-10** A push goes ahead of every other kind; on the page I move a waiting run up, down or to the top.
- **UC-QUEUE-11** I set Runs at once, Keep free for you, Start anyway after, each kind's limit and Dev servers at once in Settings › Modules, and the queue follows them.
- **UC-QUEUE-12** A run that has waited as long as Start anyway after starts as soon as a slot is free, however busy the computer is, so nothing waits forever.

## Cancelling

- **UC-QUEUE-13** An agent cancels its own run; another's only with a reason, which the session that asked then reads.
- **UC-QUEUE-14** I cancel any run on the page.

## Seeing the queue

- **UC-QUEUE-15** An agent reads the queue with `queue_status`: the waiting, running and finished runs and this computer's limits, or one run by its id.
- **UC-QUEUE-16** On the page I read a run's output while it runs and open its full log.
- **UC-QUEUE-17** The page shows at a glance how many runs wait and how busy the computer is, and more as the container grows.
- **UC-QUEUE-18** Every run of the last day is quietly in Kehikot's Inbox, never asking for my attention, and opening one shows that run on the page.
- **UC-QUEUE-19** I see the runs spaces started in every project, at work and waiting, and cancel one waiting to start.

## Telling and sharing

- **UC-QUEUE-20** When a run ends and nobody reads it, the session that asked is told in one line; a session that reads the result first is told nothing.
- **UC-QUEUE-21** Each project's runs are published as run results, so another module can show whether a change's checks pass.

## Guards and the run's environment

- **UC-QUEUE-22** An agent's heavy shell commands are queued without being asked (the guards), light ones run at once, and `KEHIKOT_DIRECT=1` runs one directly.
- **UC-QUEUE-23** A run gets my environment less anything that looks like a secret, in the folder it was asked in, and its exit code passes through unchanged.
- **UC-QUEUE-24** Only programs on this computer reach the doors that run commands, and the CLI's door only with its token: a page never does.

## Dev servers

- **UC-QUEUE-25** An agent leases a dev server on a free port, and it is stopped when released, when its time runs out or when its session ends.

## Staying healthy

- **UC-QUEUE-26** A run that sleeps in its slot, or runs past its kind's time limit, is stopped and its session told.
- **UC-QUEUE-27** A run carries on through a Queue restart and is picked up with its exit code; a waiting run keeps its place in line.
- **UC-QUEUE-28** An app restart waits behind the runs ahead of it, says what it waits for, and I can cancel it.

## Agents

- **UC-QUEUE-29** An agent is given the `/queue` skill, which asks it to run this work's heavy commands through the queue and report.

## Writing a test

- A test is a scenario in `behaviour/*.feature` that names the use cases it covers as `@UC-QUEUE-…` tags above
  `Scenario:`. Its sentences are bound to the step definitions in `behaviour/steps*.ts` and run by `bun test behaviour`.
  The scheduler scenarios use real shells with controlled time and CPU samples. The page scenarios render
  Queue in an isolated DOM with those runs. The other scenarios use the served module in `behaviour/world.ts`.
- One happy path through the use case, plus at most one failure: the one that matters to the person.
- Nothing about layout: steps say what the person or the agent can tell.
