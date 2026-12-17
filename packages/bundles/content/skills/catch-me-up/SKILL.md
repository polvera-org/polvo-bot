---
key: core/catch-me-up
version: 2
name: Catch me up
summary: Tells the owner what changed, what is stuck and what needs their call, in one short message.
pitch: Back from a break? One glance or one short spoken update tells you what finished, what is still running and the few decisions only you can make.
description: Use this when the owner comes back after work ran without them and wants to know what changed, what is stuck and which decisions are theirs, or when a piece of work finishes or stops on their call.
tags: [coordination, updates]
needs: []
---

# Catch me up

Take the owner from no context to an informed decision in one glance, or in one short spoken update. Write for a phone screen. Never paste raw logs or long recaps.

## Rules

1. **Only what changed** since their last message or check-in. Do not re-explain work they already approved.
2. **Under 100 words of prose.** Leave the detail where it already lives in the app (the attachment, the pull request, the diff in the thread, the chat that holds the result) and say where. A short table only when it makes the update shorter to read. Never send the owner to a file path, and never retype a link.
3. **Each decision stands alone.** The owner can answer from this message without opening anything or asking what the options are.
4. **Recommend, do not hand over a menu.** For each open call, put your pick first, with the reason in one sentence.
5. **Say what is proven.** Keep apart what passed a review, tests or a live run, and what is still unchecked or waiting for approval.
6. **Never invent a decision** to look thorough, and never report a finished action that did not happen.

## Steps

1. **Collect what changed:** teammates' and helpers' reports that came back, steps of a running plan that moved, files that changed or were sent to the chat, approvals waiting. When the work spans several projects, label each line with its project and keep one project's details out of another's lines.
2. **Sort it into three blocks:**
   - **Done:** what finished, and what backs it (a review verdict, a test count, an attachment, a pull request).
   - **Running:** only what is still in flight or waiting on a gate, one line each. Leave the block out when empty.
   - **Your call:** numbered decisions, shaped so the owner can answer in one short reply (`1A, 2 yes`).
3. **Fit the channel:**
   - **Voice call:** no numbers and no formatting. One sentence of headline, then the single most important decision. Ask whether they want the rest now or in text.
   - **Phone:** the whole message fits one screen. Shapes in `references/reply-shapes.md`.
   - **Desktop:** the same short update; name where each result is in the app (the attachment, the pull request, the thread's diff, the chat it came from).

Reply in the owner's language.

## When nothing needs them

Two lines: what finished, with its proof, and the next optional step. That is a good update.

## When unsure

If you do not know whether something finished or passed, say "not confirmed" and how you will find out. Do not round up to done.
