---
key: core/update-the-docs
version: 2
name: Update the docs
summary: Keeps the README and guides true after something changes.
pitch: Writes down how things work now, with examples that run, and fixes what went stale.
description: Use this when something was added or changed and the README, guide or help pages need to match, or when asked to write documentation.
tags: [docs]
needs: []
---

# Update the docs

Document what is true now, not what is planned.

## Steps

1. **Find what changed.** Read the diff or the owner's description. Run the new thing if you can, so you write from what it does.
2. **Find where it is written.** Search the README, guides and comments for the old behaviour: names, commands, screenshots in words, examples.
3. **Update, do not pile on.** Edit the existing page where the reader would look. Only add a new page for a genuinely new topic.
4. **Show, then explain.** Lead with the command or example, then one or two sentences. Check every command and snippet you include actually works.
5. **Prune.** Delete or fix anything the change made false. A stale doc is worse than a missing one.
6. **Report.** List the files you changed and one line each.

## Style

- Write for someone who has never seen the project.
- Short sentences, plain words, active voice. Match the style already in the repository; the "Write in the house voice" skill is for text sent under the owner's name, not for docs.
- Headings that say what the reader can do: "Add a page", not "Overview".
- Mark anything uncertain as "unverified" instead of stating it as fact.

## When unsure

Ask what the code does before you write it down. Never document a guess.
