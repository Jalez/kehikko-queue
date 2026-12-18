Feature: Cancelling a run
  An agent cancels its own run; another's only with a reason, which the session that asked reads. The person cancels
  any run on the page.

  Background:
    Given a Kehikot project
    And Queue starts a run as soon as it has a slot

  @UC-QUEUE-13
  Scenario: An agent cancels its own run with its key
    Given an agent's run "long" is running and holds the slot
    When the agent cancels "long" with its key
    Then the agent is told "Cancelled"
    And queue_status lists "long" as cancelled

  @UC-QUEUE-13
  Scenario: Another session's run is cancelled only with a reason, which its asker reads
    Given an agent's run "theirs" is running and holds the slot
    When another agent cancels "theirs" without a reason
    Then the agent is refused
    And the agent is told "not yours to cancel without a reason"
    When another agent cancels "theirs" because "the computer is needed for a release"
    And the agent waits for "theirs"
    Then the agent is told "the computer is needed for a release"

  @UC-QUEUE-14
  Scenario: I cancel a run on the page
    Given an agent's run "stuck" is running and holds the slot
    When I cancel "stuck" on the page
    Then queue_status lists "stuck" as cancelled
