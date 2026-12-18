Feature: An app restart waits its turn
  Restarting Kehikot to update would cut off what runs. Kehikot asks Queue to hold the restart behind the runs ahead
  of it; Queue says what it waits for, lets Kehikot go when their turn is done, and the person can call it off.

  Background:
    Given a Kehikot project
    And Queue starts a run as soon as it has a slot
    And an agent's run "build" is running and holds the slot
    And Kehikot asks Queue to hold its restart "Restart Kehikot to update to 0.7.40"
    And Queue holds it behind 1 run

  @UC-QUEUE-28
  Scenario: The restart waits for the run ahead of it, then goes
    Then queue_status says everything after the app restart waits for it, and that it waits for "build"
    When "build" finishes
    Then Kehikot is told the restart may go now

  @UC-QUEUE-28
  Scenario: I call off the held restart, and Kehikot does not restart
    When I cancel the app restart on the page
    Then Kehikot is told the restart is called off
