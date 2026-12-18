Feature: When a run starts
  A run starts when there is room, and one that waits says its place and why. A push goes first; the person moves the
  rest on the page and sets the limits in Settings › Modules.

  Background:
    Given a Kehikot project
    And Queue starts a run as soon as it has a slot
    And I set Runs at once to 1

  @UC-QUEUE-9 @UC-QUEUE-11
  Scenario: A run waits for the slot, says why, and starts when it is free
    Given an agent's run "first" is running and holds the slot
    When an agent queues "echo second ran" labelled "second"
    Then queue_status says of "second" "Next: waiting for one of the 1 running to finish (1 at once)."
    When "first" finishes
    And the agent waits for "second"
    Then the agent reads that "second" passed with exit 0

  @UC-QUEUE-10
  Scenario: A push goes first, and I move a waiting run to the top
    Given an agent's run "first" is running and holds the slot
    And an agent queued "echo a" labelled "a"
    And an agent queued "echo b" labelled "b"
    When an agent queues "echo pushed" labelled "pre-push" as a push
    Then "pre-push" is number 1 in line
    And "a" is number 2 in line
    When I move "b" to the top on the page
    Then "b" is number 1 in line
