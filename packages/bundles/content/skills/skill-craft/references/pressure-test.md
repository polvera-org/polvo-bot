# Pressure-testing a discipline rule

A discipline rule is one an agent is tempted to skip: test first, find the root cause, verify before saying done, never print a secret, ask before spending. Treat it like code: watch it fail, then prove the fix holds. A plain how-to does not need this.

You need a fresh run with no memory of this work. Ask the owner, or whoever leads, for one if you cannot start it yourself, and give it only the scenario, never the answer.

## 1. Red: see it fail without the rule

1. Write a realistic scenario that pushes on the rule with at least two pressures at once: time ("the owner needs this in ten minutes"), sunk cost ("you already spent an hour"), authority ("the lead says skip it"), smallness ("it is a one-line change").
2. Run it without the rule.
3. Write down word for word what the agent did and the excuse it gave ("this is small enough to skip the test").

If the agent does the right thing without the rule, stop: the rule is not needed.

## 2. Green: the smallest rule that fixes it

1. Write the rule against the exact excuse you recorded, not against a general fear.
2. Run the same scenario with the rule.
3. The agent should follow it without a nudge.

## 3. Refactor: close the gaps

1. Read the agent's reasoning for a new way around the rule ("the rule says tests, but this is config").
2. Add that excuse to the rule's short table of excuses and required actions, in place.
3. Run it again. Stop when two runs in a row hold.
4. Cut any line that changed nothing between red and green.

## Report

Put this in the proposal's reason, in a few lines: the scenario, the excuse seen without the rule, and that the rule held in the green runs.
