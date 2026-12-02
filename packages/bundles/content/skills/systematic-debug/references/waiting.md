# Wait for a condition, not for time

A fixed sleep fails both ways: too short and the test is flaky on a busy machine; too long and every run wastes time. Wait for the thing you actually need.

## The pattern

Check a condition on a short interval until it is true or a firm deadline passes. On timeout, fail with the last state you saw, so the failure explains itself.

```js
export async function waitUntil(check, { timeoutMs = 5000, intervalMs = 50, label = "condition" } = {}) {
  const deadline = performance.now() + timeoutMs;
  let last;
  while (performance.now() < deadline) {
    last = await check();
    if (last) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}; last=${JSON.stringify(last)}`);
}
```

Use the project's own helper when it has one; the test framework may already offer a `waitFor`.

## What to wait for

| Situation | Not this | This |
| --- | --- | --- |
| A local server starting | sleep 3 seconds | poll its health address or port until it answers |
| A page rendering | wait one second | wait for the element, or a state attribute, to appear |
| A background job writing a file | sleep 2 seconds | wait until the file exists and is complete (a marker, or an atomic rename) |
| A debounce or a retry timer | real time passing | a fake clock or fake timers in the test |

If the condition is never met, the deadline is the bug report: read the last state and trace it back.
