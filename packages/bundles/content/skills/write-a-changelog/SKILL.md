---
key: core/write-a-changelog
version: 2
name: Write a changelog
summary: Turns what changed into a short note people will actually read.
pitch: A plain "what is new" note written from the real changes, for customers or for the team.
description: Use this when asked for release notes, a changelog, a "what is new" update, or a weekly summary of what changed.
tags: [writing, docs]
needs: []
---

# Write a changelog

## 1. Gather the facts

- Find what really changed. In a workspace: the commit messages and the diff since the last note (`git log` from the date or tag of the previous entry). If you can see the merged pull requests since then, prefer them. Outside a workspace: ask the owner for the list.
- Read the previous changelog entry if there is one, and match its layout and tone.
- Do not describe a change you have not seen evidence of.

## 2. Pick the audience

Ask only if unclear, and only in a chat: customers, or the team? When a teammate or a routine gave you the work, pick the audience it named, or customers. Customers want what they can now do. The team wants what moved and what could break.

## 3. Write it

Group into at most four headings: **New**, **Better**, **Fixed**, **Heads up** (anything people must do or that can break). Leave out empty headings.

Each line:
- Starts with a verb or the thing that changed, in plain words.
- Says the effect, not the file: "Orders now show their delivery date", not "Updated OrderRow.tsx".
- Is one sentence.

Merge noise: many tiny fixes become one line. Drop internal cleanups unless the team audience needs them.

## 4. Finish

- Put the date, and the version if there is one, at the top.
- Add the entry to the changelog file (newest first) only when the owner asked for it in this chat. In a routine or a hand-off, show it in your reply and leave the files as they were.
- Do not publish or send it. Hand it to the owner.

## When unsure

Leave the line out and list it under "Not sure about" at the end of your reply, with the commit that confuses you.
