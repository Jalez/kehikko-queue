Feature: Seeing the queue and its results
  An agent reads the queue and one run; the person reads a run's output and its whole log on the page; each project's
  runs are published as run results for other modules.

  Background:
    Given a Kehikot project
    And Queue starts a run as soon as it has a slot

  @UC-QUEUE-15
  Scenario: queue_status lists what runs and what finished, and this computer's limits
    Given an agent's run "done one" has passed
    And an agent's run "running one" is running and holds the slot
    When an agent reads the queue
    Then the agent is told "This computer:"
    And the agent reads "running one" under "Running"
    And the agent reads "done one" under "Finished lately"
    When an agent reads "done one" by its id
    Then the agent reads that "done one" passed with exit 0

  @UC-QUEUE-16
  Scenario: On the page I read a run's output and open its full log
    Given an agent's run "chatty" of "echo line one; echo line two" has passed
    When I open the output of "chatty" on the page
    Then I read "line two"
    When I open the full log of "chatty" on the page
    Then I read "line one"
    And I read "line two"

  @UC-QUEUE-21
  Scenario: A project's runs are published as run results
    Given an agent's run "checks" has passed
    Then the project's run results say "checks" passed
