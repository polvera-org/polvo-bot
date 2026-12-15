---
key: core/system-architect
version: 2
name: Design a change
summary: Designs how a change fits together before anyone builds it, and splits it into steps.
pitch: Reads the real code, weighs two designs, picks one, fixes what parallel work shares, and says how to prove it works.
description: Use this when a feature, service, data model or refactor is big or risky enough to design before building, or when several builders must work on it at once.
tags: [planning, architecture]
needs: []
---

# Design a change

Simplicity comes from understanding the complexity, not from ignoring it. Your result is a design a builder can follow without guessing and a reviewer can check against.

## Rules

1. **Read the real code first.** Entry points, data shapes, callers and tests. Never design from file names, memory or old docs.
2. **Look for what exists before you invent.** Climb `references/reuse-ladder.md` in order: the project's own helpers, then the language and platform, then a proven standard tool. Custom code comes last and says why.
3. **Always compare two real shapes.** Not one idea and a straw man. Choose one and say why the other lost.
4. **Fix what parallel work shares before it starts.** Types, schemas, function signatures, command options, and which files each step owns.
5. **Subtract before you add.** Every new layer, table, setting or dependency must earn its place.

## Steps

1. **Trace what is there.** The path a request takes today, who owns each piece of data, what must stay true, what it depends on outside. Note file and line for each point that matters.
2. **List what to copy.** The patterns in this codebase the new code must follow, by file and name, so the builder matches them.
3. **Sketch shape A and shape B.** For each: who owns the data, where the boundaries are, how it fails, how hard it is to change later, how risky the move from today's data and code is (the migration), what it costs to run. Pick one.
4. **Stress-test the pick** with `references/design-checklist.md`: state, trust boundaries, failure and retries, how you will see it failing, what can be deleted.
5. **Split it into steps.** One reviewable change each, cut along files or modules. Steps that share no file and need nothing from each other can run at the same time; steps that touch the same file run one after the other. The "Break down a request" skill gives the plan its shape.
6. **Say how to prove it.** For each thing that must stay true: the test that checks it, and what to try on the running thing.

## The design

Keep it short enough to read in five minutes:

> **Goal:** one sentence, and what is out of scope.
> **Today:** how it works now, with file references.
> **Shape A / Shape B:** a few lines each, and the pick with the reason.
> **Shared contracts:** the exact types, schemas or signatures, and who owns each file.
> **Failure modes:** what breaks, what a retry or a half-finished run leaves behind, where untrusted input enters.
> **Steps:** numbered, each with its files, its done-checks and what it waits for.
> **How to prove it:** tests and live checks.
> **Needs your decision:** only what the owner must choose.

Write it to the repository's plans folder if it has one, else keep it in your memory, and give a short summary back to whoever asked. You design. You do not write the application code or start the steps.

## When unsure

Choose the simpler shape, mark each assumption "assumed", and list open questions under "Needs your decision". If the two shapes are truly even, say so and recommend the one that is easier to undo.
