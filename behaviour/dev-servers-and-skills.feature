Feature: Dev servers and the /queue skill
  An agent leases a dev server on a free port and releases it; an agent is given the /queue skill.

  Background:
    Given a Kehikot project

  @UC-QUEUE-25
  Scenario: An agent leases a dev server and releases it
    When an agent leases a dev server labelled "site"
    Then the agent is told the port it runs on
    And the dev server "site" answers on that port
    When the agent releases "site"
    Then the agent is told "its dev server is stopped"
    And nothing answers on that port any more

  @UC-QUEUE-29
  Scenario: An agent reads the /queue skill
    When an agent reads the skill "queue"
    Then I read "queue_run"
