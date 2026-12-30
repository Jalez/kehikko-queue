Feature: Approved Bee browser runs
  @UC-QUEUE-1 @UC-QUEUE-2 @UC-QUEUE-13
  Scenario: Bee has one slot independent of a full Mac
    Given a Kehikot project
    And Queue starts a run as soon as it has a slot
    And I set Runs at once to 1
    And an agent's run "local" is running and holds the slot
    And the machine approves a fake Bee runner for the clean project
    When the agent requests Bee as "first"
    Then queue_status lists "first" as running
    When the agent requests Bee as "second"
    Then queue_status says of "second" "Waiting for the Bee slot"
    When the agent cancels "first" with its key
    Then the agent is told "Bee may still be running"
    When the agent waits for "second"
    Then the agent is told "fake runner received only the commit"
    And queue_status lists "second" as failed with exit 17
    When the agent requests Bee as "disconnected"
    When the agent waits for "disconnected"
    Then the agent is told "Bee outcome unknown"
    And queue_status lists "disconnected" as lost
    And the project records the lost run without a verdict and the failed run with its exit
    When "local" finishes
    Then queue_status lists "local" as passed
    And Bee refuses non-executable runners, shell text, bad refs, unpushed commits and dirty projects
