# Design checklist

Go through each point that applies before you fix the shared contracts.

## 1. Data and state

- Does every store that changes (a file, a table, a cache, a queue, memory) have exactly one owner?
- Are impossible states ruled out by the types, enums or schema, instead of caught later with `if` checks?
- If two steps can run at once, do they touch separate files or records, or is there an explicit order or lock?

## 2. Boundaries and trust

- Is every untrusted input (requests, command options, webhooks, uploaded files, model and tool output) checked once, where it enters?
- Does the core logic stay free of transport and framework details?
- Are the walls the project draws (between accounts, spaces or projects, and around secrets) enforced by the structure, not by convention?

## 3. Failure and retries

- What happens on a partial failure, a timeout, a duplicate delivery, or a restart halfway through?
- Are migrations, scripts and write paths safe to run twice?
- Does every call to the outside have a timeout, a bounded retry and an error that surfaces instead of being swallowed?

## 4. Seeing it run

- When it fails in use, what tells someone: a log line with enough context, an error that reaches the owner, a status or a count to look at?
- Can you tell a slow or stuck run from a finished one without reading the code?
- Does nothing secret end up in those logs or messages?

## 5. Restraint and proof

- Could any new abstraction, setting or dependency be removed without losing correctness? Then remove it.
- Are the existing patterns to copy named by file, so the builder matches them?
- Is there a concrete test or live check for each thing that must stay true?
