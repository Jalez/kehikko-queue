Feature: From a shell or a git hook
  `kehikot-queue run` stands in for the command: it waits its turn, prints the command's output, and exits with the
  command's own code. When Queue is not there, the command runs right there, so a hook never breaks.

  Background:
    Given a Kehikot project
    And Queue starts a run as soon as it has a slot

  @UC-QUEUE-3
  Scenario: A shell's run prints the command's output and exits with its code
    When a shell runs "echo built it; exit 4" through kehikot-queue, labelled "shell build"
    Then the shell prints "built it"
    And the shell exits with 4
    And queue_status lists "shell build" as failed with exit 4

  @UC-QUEUE-4
  Scenario: With Queue away, the command runs right there
    Given Queue is not running
    When a shell runs "echo ran anyway; exit 2" through kehikot-queue, labelled "hook"
    Then the shell is told "Queue is not running"
    And the shell prints "ran anyway"
    And the shell exits with 2

  @UC-QUEUE-5 @UC-QUEUE-2
  Scenario: A detached run returns at once, and a shell waits for it later
    When a shell queues "echo detached and done" through kehikot-queue without waiting, labelled "later"
    Then the shell exits with 0
    And the shell prints "Queued as"
    When a shell waits for "later" through kehikot-queue
    Then the shell prints "detached and done"
    And the shell exits with 0
