# Shape of the live test results

Use this shape in your reply, or in the review file when the repository keeps one.

```markdown
## Live test
- **Verdict:** pass | fail
- **Surfaces:** command line / API / page / background job
- **Where:** operating system, runtime versions, local port or scratch folder
- **Looked at:** the pages, widths and themes of every screenshot you read, or "no pages"

## Scenarios
| # | Scenario | Command or action | What came back | Result |
|---|---|---|---|---|
| 1 | normal path | `<command or request>` | <exit code, status, key output> | pass |
| 2 | bad input | `<command or request>` | <what happened> | fail |

## Problems found
### 1. [blocking | should fix | minor] <short title>
- **Probably in:** `path/to/file:line`
- **Steps to repeat:**
  1. `<exact command or input>`
- **Expected:** <what should happen>
- **Actual:** <the exact error or output, or the screenshot file>
- **Test to add:** <one line the builder can turn into a test>

## Not checked
- <what could not be run here, and why, or "nothing">
```
