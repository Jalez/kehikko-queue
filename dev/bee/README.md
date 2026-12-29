# Optional Bee browser recipe

Operator review only. Nothing here provisions access or dispatches automatically.

* Protect Queue, the approved checkout and Git metadata, its private client
  `bee/kehikko-browser` (Python 3), and SSH configuration from job writers.
  Pin the host key. The dedicated alias `bee-queue` must terminate at a
  restricted Linux identity with a forced, operator-owned `worker` command.
  Disable shell access, forwarding, PTY, user startup files and environment
  overrides. Permit only this trusted wrapper to launch the specified service
  through a restricted privilege boundary. Never grant general systemd access
  to a job. The existing Windows login and WSL bash bridge are unsuitable.
* Require a persistent system manager outside SSH session cleanup, supporting
  ExitType=cgroup and DynamicUser. Install the reviewed executable
  /opt/bee/browser.sh and a single reviewed lowercase public commit in
  /etc/kehikko-bee/approved-sha under administrator control. Provide Git,
  Bun 1.4.0 and Playwright system dependencies. Isolate the runner from
  credentials, other workloads, private networks, host mounts and privileged
  sockets. Review dependencies too. DynamicUser alone is insufficient.
* Every caller, including manual runs, must use this same manager and unit.
  Start refuses an occupied name immediately. The service owns the name
  through cgroup teardown even when SSH disappears. Legacy scripts bypass
  this lock. Do not mix them. Before enabling, verify concurrent refusal,
  disconnect survival and process cleanup on the target Linux installation.

The service gets 35 minutes including fetch and install, plus 30 seconds for
startup and 15 for shutdown. The client waits at most 2200 seconds. Logs
stay in the worker journal. Only a clean SSH exit with a known reply confirms
pass or failure (client exits 0 or 17). Busy, timeout and missing confirmation
end as Queue's terminal `lost` with unknown outcome. Cancellation stops only
the client. Check the unit and journal before any manual resubmission.
There is no replay protection after release, result recovery or retry.

Synthetic checks in Queue (no SSH, manager or network required):

    python3 -I dev/bee/check.py
    bun test ./behaviour/features.test.ts -t 'Bee has one slot'
