Feature: Guards, the run's environment and the doors
  An agent's heavy shell commands are queued without being asked, light ones run at once. A run gets the caller's
  environment less its secrets. Only programs on this computer reach the doors that run commands.

  Background:
    Given a Kehikot project
    And Queue starts a run as soon as it has a slot

  @UC-QUEUE-22
  Scenario: Under the guard, a light script runs at once and a heavy one is queued
    Given the project's package.json has the scripts "lint" as "echo linted" and "typecheck" as "tsc --noEmit"
    When a shell runs "bun run lint" under the guard
    Then the shell prints "linted"
    And nothing running "bun run lint" is in the queue
    When a shell runs "bun run typecheck" under the guard
    Then the queue has a typecheck run of "bun run typecheck"
    When a shell runs "KEHIKOT_DIRECT=1 bun run lint" under the guard
    Then the shell prints "linted"

  @UC-QUEUE-23
  Scenario: A run gets the environment less its secrets, in the folder it was asked in
    Given the module's environment has "QUEUE_DEMO_COLOUR" as "teal" and "QUEUE_DEMO_TOKEN" as "s3cret"
    When an agent queues "echo colour=$QUEUE_DEMO_COLOUR token=${QUEUE_DEMO_TOKEN:-none}; pwd; exit 7" labelled "env" in the folder "app" of the project
    And the agent waits for "env"
    Then the agent reads "colour=teal" in its output
    And the agent reads "token=none" in its output
    And the agent reads the folder "app" of the project in its output
    And the agent reads that "env" failed with exit 7

  @UC-QUEUE-24
  Scenario: A page and a program without the token are refused
    When a page asks the MCP door to queue "echo from a page"
    Then the page is refused
    When a program without the token asks the CLI's door to queue "echo without the token"
    Then the program is refused
