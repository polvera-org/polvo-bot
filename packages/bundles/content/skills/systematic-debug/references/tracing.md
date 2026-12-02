# Tracing a fault back to where it starts

When a failure shows up far from its cause, do not patch the place it crashed. Walk upstream until you find the first broken rule.

## Steps

1. **Name the broken rule where it crashed.** Exactly which value, type, state or order was wrong?
2. **Look at what produced it.** Who passed that value or changed that state? Could it already have been wrong before that?
3. **Repeat upstream** until you reach the first line where valid input or state became invalid: a parser, a schema default, a cache key, two things interleaving, a setting, a stale build.
4. **Fix it there, and guard the edge.** Fix the producer, and check input where it enters so bad state fails loudly instead of travelling on.

## Narrowing quickly

- **Check what is really running.** The file path, how fresh the build is, which runtime and version, which working folder, which settings were loaded. Many impossible bugs are a stale build or the wrong path.
- **Halve the problem.** Cut a large failing input in half until the smallest failing piece is left. For a regression between a good commit and now, use `git bisect`.
- **One change at a time.** Three edits at once will not tell you which one fixed it, or which one hid it.
- **Compare a good run and a bad run.** Same command, two environments or two commits: the first difference in their logs is a lead.
