---
section: Fixes
issues: [232]
---
**Failure reasons no longer start with an error's class name.** A proposal that could not be
published, a push that did not go through, a folder that could not be cloned or fetched, and a
Slack message that could not start a run now say the reason in plain words, still with secrets
masked, instead of starting with `EngineError:` or `WorkspaceError:`.
