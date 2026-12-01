# Review: tool call rows

Flow `tool-call-rows`, branch `feat/tool-call-rows`. Reviewer: Vero (independent, read and run
only; Claude Opus 5.5). Three passes on 2026-12-01. Final verdict: **approved** at `bb65418c`.

## What was checked

- Secrets and trust boundaries of what a run now stores (commands, diffs, a terminal output tail).
- Gate integrity: no test deleted, skipped or weakened; the new tests fail without their fixes.
- Correctness of the contract, the run log's rules, the web model and the command layout.
- The rows in a browser, on the web mock: light, dark and 390px wide.

Checks ran on the check box, step scope (changed packages only), never the full suite.

## Findings and what became of them

| # | Severity | Finding | Outcome |
|---|---|---|---|
| 1 | blocker | A diff was trimmed to its changed lines before redaction, so a private key edited in place lost its BEGIN line and its body was stored in clear | Fixed in `8d2f9fcc`: each side is redacted whole, then trimmed. Re-probed with four key formats and CRLF: nothing stored |
| 2 | should-fix | A plugin could store 50 MB through uncapped diff paths and 20 MB through update summaries | Fixed in `e6ea22dd`: paths cut to 1,024 characters and counted in the total; summaries redacted, then cut to 200 |
| 3 | should-fix | `notebook_path` and `filePath` were not read as a sensitive file's path; a sensitive call relabelled as a terminal call kept its output | Fixed in `921b27ae` |
| 4 | should-fix | An open terminal row showed the allowed command twice | Fixed in `f775e7e6`: the command once, "Allowed without asking" on the facts line; Copy gives the command as it ran |
| 5 | blocker (second pass) | The 64 KiB output window could start inside a private key, whose tail lines were then stored in clear | Fixed in `bb65418c`: the window starts at a line, and a key tail without its BEGIN line is dropped before redaction. Re-probed with nine variations: nothing stored |

## Known and accepted

- No transport reports an exit code yet, so a terminal row says "Done" or "Didn't work", not "Exit N".
- Diffs show no line numbers: an edit's number belongs to its fragment, not to the file.
- If a call sends a file's content before it names a sensitive path, the earlier content stays stored. No current transport is known to do this.
- A producer cuts a call's summary (80 or 200 characters) before the run log redacts it, so a token cut short may not match its pattern. This was already so before this branch; the same cut summary now also rides on updates. Follow-up: let the run log see the whole line.
- A key whose BEGIN line the edit itself removes is not recognised by the redactor. Already so before this branch.
- If an agent reuses one message id across a tool call, its later words join the earlier block and sit above the row.

## Not verified

- A real agent run over ACP with a long-running command.
- The full check suite.
- The Copy button's clipboard content in a real browser (a unit test covers it).
- A screen reader by ear; hover and pressed contrast by eye.
