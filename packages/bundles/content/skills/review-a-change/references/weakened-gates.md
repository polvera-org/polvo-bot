# Weakened gates

A green run means nothing if the checks were weakened to get it. Look at every change to tests, lint and type settings, timeouts and the checks the project runs. Each of these is blocking:

1. **Deleted or skipped tests.** An assertion removed, a case commented out, a `.skip`, `xfail` or `only` added, with no agreed change to what the code must do.
2. **Softer assertions.** An exact value replaced by "is not empty", "is defined" (`is not None`, `len(x) > 0`, `toBeDefined()`), `assert True`, or a pattern so loose that broken output passes.
3. **Swallowed failures.** A catch-all that ignores the error (`except Exception: pass`, an empty `catch {}`), or `|| true` on a command whose failure matters.
4. **Longer timeouts.** A doubled timeout or a new sleep that hides a race or a slowdown instead of fixing it.
5. **Blanket silencing.** A new ignore comment for the type checker or linter (`# type: ignore`, `# noqa`, `@ts-ignore`, `eslint-disable`), or a looser schema (`additionalProperties: true`), that hides a real fault. One with a written reason that holds is fine; check the reason.
6. **Fake proof.** The unit under test replaced by a mock, so the test passes even when the real code is broken.

For each one: give the file and line, name the gate, and ask for it back at full strength with the real cause fixed.
