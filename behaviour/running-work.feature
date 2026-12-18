Feature: Running heavy work through the queue
  Heavy work from every session waits its turn in one queue for the whole computer, and whoever asked reads its own
  result: passed or failed, the exit code and the end of the output.

  Background:
    Given a Kehikot project
    And Queue starts a run as soon as it has a slot

  @UC-QUEUE-1 @UC-QUEUE-2
  Scenario: An agent queues a command and waits for its result
    When an agent queues "echo hello from the queue" labelled "greet"
    Then the agent is answered with the run's id, its key and the line that waits for it
    When the agent waits for "greet"
    Then the agent reads that "greet" passed with exit 0
    And the agent reads "hello from the queue" in its output

  @UC-QUEUE-2
  Scenario: A run that fails is said as failed, with the end of its output
    When an agent queues "echo something broke; exit 3" labelled "broken"
    And the agent waits for "broken"
    Then the agent reads that "broken" failed with exit 3
    And the agent reads "something broke" in its output

  @UC-QUEUE-6
  Scenario: A red test written before the fix fails as expected
    When an agent queues "exit 1" labelled "red first", expected to fail
    And the agent waits for "red first"
    Then the agent reads that "red first" failed with exit 1
    And the agent is told "as expected"

  @UC-QUEUE-7
  Scenario: A folder that is not ready is refused before the run waits
    When an agent queues "echo never" labelled "unready", with the preflight "test -d node_modules"
    Then the agent is refused
    And no run "unready" is in the queue

  @UC-QUEUE-8
  Scenario: A command that only sleeps is refused, not queued
    When an agent queues "sleep 30" labelled "nap"
    Then the agent is refused
    And the agent is told "Waiting belongs outside the queue"
    And no run "nap" is in the queue
