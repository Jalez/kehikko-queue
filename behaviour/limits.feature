Feature: Work that waits, stops or survives a restart

  @UC-QUEUE-12
  Scenario: Waiting out the busy computer
    Given a busy computer with one free slot and a minute wait limit
    When I queue a check on the busy computer
    Then the check waits until the minute is up
    And it starts even though the computer is still busy

  @UC-QUEUE-17
  Scenario: Resize the queue while two runs wait
    Given one check running and two waiting
    When I look at the queue in a short container
    Then I see two waiting and how busy the computer is
    And growing the container reveals the list, rows and full detail

  @UC-QUEUE-18
  Scenario: Open a recent run from the Inbox
    Given one check running and two waiting
    When I open the running check from the Inbox
    Then the quiet item leads to that check
    And a day later the old items drop out

  @UC-QUEUE-26
  Scenario: A check sleeping in its slot
    Given one check running and two waiting
    When the check uses no CPU and writes nothing for a minute
    Then Queue stops it and tells its session "idle in its slot"
    And the next check gets the slot

  @UC-QUEUE-26
  Scenario: A check past the time limit and grace period
    Given one check running and two waiting
    When the check exceeds its two minute limit and grace period
    Then Queue stops it and tells its session "past the 2 min"
    And the next check gets the slot

  @UC-QUEUE-27
  Scenario: Restart during a running check
    Given one check running and two waiting
    When Queue restarts while the first check is still running
    Then the two waiting checks keep their order
    When the original check exits with code 7
    Then Queue reports its failure with code 7
    And the next check gets the slot
