# Reply shapes

Use the smallest shape that lets the owner answer in five seconds, from a phone or by voice.

## 1. The usual catch-up

```text
**Done**
- [project] <outcome in 12 words or fewer> (<proof: review approved, 44 tests pass>), <where it is: the preview card, the pull request, the chat with the result>

**Running**
- <one line if anything is still going; leave the block out if not>

**Your call** (reply like `1A, 2 yes`)
1. **<Decision>** (my pick: A)
   - **A:** <option, and its trade-off in a few words>
   - **B:** <option, and its trade-off in a few words>
2. **<Approval: the exact action and who it reaches>** yes / no
```

## 2. Approval before acting

For anything that publishes, sends a message to other people, spends more than the owner expected, or cannot be undone. Say the exact effect before you ask:

```text
**Approve before I act:**
- **Action:** <send this email to X / publish the page / delete these 12 files>
- **Preview:** <the draft, the preview card, or the list>
- **Effect:** <who sees it, or what cannot be undone>
Reply `go`, or tell me what to change.
```

## 3. Stuck after two tries

When a review sent the same point back twice, or a teammate hit a problem in the design:

```text
**Paused after two tries on <step>**
- **Why:** <one sentence, with the file and line or the failing behaviour>
- **My pick: A:** <rethink the design / accept the trade-off / drop this part>
- **B:** <the other way>
```

## 4. Spoken catch-up

Plain sentences, no lists:

> "Quick catch-up. The parser is finished and the review passed with all tests green. One question before the launch post is drafted: lead with speed or with privacy? I would lead with privacy; it is the sharper claim. Want the draft next?"
