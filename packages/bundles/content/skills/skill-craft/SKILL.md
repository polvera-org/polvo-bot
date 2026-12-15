---
key: core/skill-craft
version: 2
name: Write and fix a skill
summary: Writes, trims and audits skills, and turns a repeated mistake into a lasting fix.
pitch: When an agent keeps getting the same thing wrong, this finds the one place the rule belongs, drafts the smallest fix, checks it, and proposes it to you.
description: Use this when writing a new skill, trimming, auditing or pressure-testing one, or when the owner has corrected the same agent mistake twice and it should not happen a third time.
tags: [skills, improvement]
needs: []
---

# Write and fix a skill

A skill teaches an agent one job. A good one prevents a real mistake with the fewest words. Every line costs attention on every run that loads it.

## What a skill is here

- A skill is saved in the space, not in a folder: a **name** (lowercase letters, digits and hyphens), a **description** that starts "Use this when" and says when to use it, and a **body** (the SKILL.md text). Agents see the description every turn and read the body when it fits. Any skill can also carry support files (`references/`, `scripts/`) that each run writes beside the body.
- An agent has a skill when it is attached to it.
- **You change a skill by proposing it, never by writing files.** `read_skill` reads one you may change (those attached to you; a lead may read any). `propose_skill_change` sends the change: name the skill and give only what changes, plus a reason; with no skill named it proposes a new one, attached to you unless you set `attachToSelf` to false. Nothing is saved until the owner approves the diff. `list_change_proposals` shows what is open; `withdraw_change_proposal` takes yours back.
- **A proposal carries the name, description and body only.** Support files are left as they are: they are set through the skills API or by the owner, never by a proposal. A skill you propose must stand on its own in its body. If it truly needs a script or a long reference, say so in the reason, so the owner can add the files.
- A rule that belongs in your own instructions goes through `get_my_prompt` and `propose_prompt_change`. You can only propose for yourself; for another agent, tell the owner the exact line to change and why.

## Rules

1. **Name the failure first.** Before writing a rule, write what an agent actually does wrong without it, with one real example. No observed failure, no rule.
2. **Code before prose.** If the failure is mechanical (a format, a sum, a broken link, a missing field), a check in code beats a sentence. Propose the script, or a check in the repository, and keep prose for judgment.
3. **Every line earns its place.** Cut what a capable model does anyway: generic advice, "be thorough", how to use an obvious tool.
4. **Match the form to the failure.** A skipped gate needs a plain prohibition; a messy result needs an exact template; a forgotten item needs a checklist. `references/edit-ladder.md` has the table.
5. **Edit in place.** Fix the section where the rule lives. Never add a "Note: also remember" at the bottom.
6. **One home per rule.** A rule lives in one skill, or in one agent's instructions, or in a check. Not in all three.
7. **Portable and public-safe.** No machine paths, nothing outside the skill's own files, scripts run through their interpreter (`node`, `sh`), no secrets. A skill that needs a program (`git`, `ffmpeg`) says so near the top of its body and what to do when it is missing; it never installs one at run time. No person, company or agent names: names differ per install, so write "the owner", "the reviewer", "a teammate". Name actions (read a file, run a command, ask the owner), not one coding tool's features.

## Where words go

| Part | What it holds | Budget |
| --- | --- | --- |
| Description | When to use it, as triggers. Never a summary of the body. | One line, under about 260 characters |
| Body | The job: rules, steps, the result's shape, a "When unsure" section | Under 150 lines |
| `references/` (support file, not by proposal) | Depth: rubrics, checklists, examples, each with a "read this when" line in the body | As needed |
| `scripts/` (support file, not by proposal) | Mechanical work, run with its interpreter, with `--help` | As needed |

## Steps

1. **Read before you write.** `read_skill` the skill, and the agent instructions that point at it. Look for an existing skill that should hold the rule before you make a new one.
2. **Draft the smallest change** that closes the failure. For a new skill: a title, a one-paragraph purpose, rules, steps, the shape of the result, "When unsure".
3. **Audit it.** Put the draft in a scratch folder outside any repository (a folder with SKILL.md, or one Markdown file with front matter) and run `scripts/audit.mjs` with node from this skill's folder: `node scripts/audit.mjs <folder-or-file>` (`--json` for the full report). It checks the name, the description, the body's length and "When unsure" section, that every file named is shipped and every file shipped is named, machine paths, reaching outside the skill, bare script calls, things that look like secrets, and that scripts parse; it warns on front matter keys no loader reads and prints an approximate token count. Fix every error. For a folder with support files, prove it stands alone: copy just that folder to an empty scratch folder and run the audit and each script's `--help` there.
4. **Test a discipline rule** before trusting it: `references/pressure-test.md`. Skip this for a plain how-to.
5. **Propose it** with `propose_skill_change`. The reason says what went wrong (with the two real cases, if it is a repeated mistake), what the change does, and what you tested. Changing a skill installed from the Market makes it differ from the Market version: say so in the reason.

## A repeated mistake

When the owner corrects the same thing twice, or a review finds the same kind of problem twice:

1. Write down both cases: what happened, where, what the owner said.
2. Find why the rule did not hold: missing, in the wrong place, too soft, buried, or contradicted by another line.
3. Pick its one home and its form (Rules 2, 4 and 6).
4. Draft, audit, test, propose, as in Steps.
5. Tell the owner in one line what you proposed and why, and keep the two cases in your memory so the next slip can be checked against the fix.

Do not fix it by adding a reminder to your own notes only. A fix the next run cannot see is not a fix.

## When unsure

Propose the smaller change, and say in the reason what you left out and why. If you cannot tell which skill should hold the rule, ask the owner with your best guess. When a teammate or a routine gave you the work, draft and audit it, and leave the proposal for the owner to decide.
