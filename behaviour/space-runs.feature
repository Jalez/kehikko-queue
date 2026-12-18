Feature: The runs spaces started
  Kehikot starts work in spaces, every project's, and holds the starts that wait for one of the person's limits.
  Queue reads them from Kehikot and shows them; cancelling a start that waits is the person's press.

  @UC-QUEUE-19
  Scenario: I see the runs spaces started, at work and waiting, and cancel one waiting to start
    Given a Kehikot project
    And in Kehikot, the space "Login" has a run at work: "Fix login" in Claude
    And in Kehikot, a start "Index it" waits in the space "Search" for the at-work limit, 3 of 3
    When I look at Space runs on the page
    Then Space runs counts "1 at work, 1 waiting"
    And Space runs shows "Fix login" at work, in "Shop · login · claude · 4f2a91c0"
    And Space runs shows "Index it" waiting "#1": "at-work limit full · 3 of 3"
    When I cancel the start "Index it" in Space runs
    Then Space runs shows nothing waiting
    And Space runs counts "1 at work"
