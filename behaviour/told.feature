Feature: Telling the session that asked
  A run's result waits a moment to be read. Unread, the session that asked is told it in one line, through Kehikot;
  read first, it is told nothing.

  Background:
    Given a Kehikot project
    And Queue starts a run as soon as it has a slot
    And the agent's conversation is placed in Kehikot

  @UC-QUEUE-20
  Scenario: A run nobody reads is told to the session that asked, in one line
    When an agent queued "echo built" labelled "build"
    Then the agent's conversation is told in one line “Run "build" passed (exit 0)”

  @UC-QUEUE-20
  Scenario: A session that reads its result first is told nothing
    When an agent queued "echo checked" labelled "check"
    And the agent waits for "check"
    Then the agent's conversation is told nothing of "check"
