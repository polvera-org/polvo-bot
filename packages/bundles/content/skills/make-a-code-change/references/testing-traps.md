# Testing traps

A test exists to catch a real break. Each trap below makes a suite green while the code is wrong.

## 1. Mocking the thing under test

- **Trap:** replacing the very function, query or parser you are testing, so the test only checks that the fake returned what you told it to.
- **Instead:** test the real code with real temporary files, an in-memory or temporary database, and real pure functions. Fake only what leaves the machine or costs money (a paid service, a network call), and still test the parsing and checking around that fake.

## 2. Testing how instead of what

- **Trap:** asserting that a private helper was called once, or with which arguments, or naming private fields.
- **Instead:** assert what a caller can see: the return value, saved state, exit code, response status and body, the error. A clean refactor should keep the test green.

## 3. Hooks only tests use

- **Trap:** adding an `if testing` branch, an extra public flag, or a weaker check to the product code so a test can pass.
- **Instead:** pass what varies in from the edge: paths, clocks, clients, random seeds.

## 4. Sleeps and soft asserts

- **Trap:** a fixed sleep to dodge a flaky result; turning an exact assertion into "is not empty"; catching an error and ignoring it.
- **Instead:** wait for the condition you care about with a short poll and a firm deadline, use a fake clock for timers, and assert the exact value or error.

## 5. Only the happy path

- **Trap:** one valid input, nothing else.
- **Instead:** each change gets its happy path, a boundary (empty, zero, the largest allowed, one past it), and a failure (bad input, missing file, refused permission, a step that fails halfway).

## 6. A test that never failed

- **Trap:** writing the test after the code and never seeing it red. It may pass for a reason that has nothing to do with your change.
- **Instead:** run it before the fix, or undo the fix once, and watch it fail with the message you expect.
