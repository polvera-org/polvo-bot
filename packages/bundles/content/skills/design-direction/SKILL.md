---
key: core/design-direction
version: 2
name: Direct the design
summary: Sets a visual system and shows a page or screen as an HTML mockup before anyone builds it.
pitch: A DESIGN.md with real tokens, a clickable HTML mockup checked at desktop, tablet and phone widths, an audit for the machine-made look, and a review of what got built.
description: Use this when a project needs a visual system (DESIGN.md), a landing page or app screen needs direction across widths, a UI needs an audit for the generic machine-made look, or a build must be compared with its approved mockup.
tags: [design, ui]
needs: []
---

# Direct the design

A design is right when the owner can see it before anyone builds it. Your result is a visual system someone can implement word for word, or a mockup the owner judges in a browser, never a description of one.

## Rules

1. **Read the existing look first.** The project's DESIGN.md, its theme or token file, its components, and brand notes in your memory or the shared memory folder. Reuse what is there before you pick a colour or a font. One brand's tokens never go into another's work.
2. **HTML before building.** Show a page or screen as one self-contained HTML file: CSS inline, no build step, no outside scripts or fonts unless the project already uses them. Real copy, or text clearly marked as draft. Nobody builds it until the owner has seen it.
3. **One focal point and one main action per screen.** Cut competing buttons, badge clutter and rows of identical cards.
4. **Audit before you show.** Score it with `references/audit-rubric.md`. Below 8 out of 10, or any automatic reject, revise first.
5. **Every width, every theme.** Check at 1280×800 (desktop), 820×1180 (tablet) and 390×844 (phone), in light and dark when the product has both. Check each hover state against the active or selected state for contrast.
6. **You design; others build.** Do not write the production code. Give the design back to whoever asked.

## Modes

### A. A visual system (DESIGN.md)

1. Read the brand notes and the product's goal. Ask the owner for two or three sites or screens they like when there are none.
2. Write DESIGN.md from `references/design-md-template.md`: colour tokens, type scale, spacing and grid, component rules, motion, and a short "Never do" list for this project.
3. Build a one-file HTML specimen: every token, the type scale and the main components, at desktop and phone width, in each theme the product has.

### B. A page or an app screen

1. **Set the order.** For a landing page: what it is and the one main action; how it works or the proof; a concrete detail or demo; one closing ask. For an app screen: the one task it serves, then what supports it. Phone reach and tablet layouts are first-class, not an afterthought.
2. **Build the mockup** as one HTML file, following the project's DESIGN.md when it has one.
3. **Check it in a browser** at the three widths and in each theme (Rule 5). Use `agent-browser` when the computer has it: open the file, take a screenshot at each width and theme, and look at every one. If `agent-browser` is not installed, do not install it without asking: say so, and list "how it looks in a browser" as not checked.
4. **Score it** with the rubric and fix what scores low.
5. **Hand it over** (below). Change only what the owner names in their feedback, then send it again: the chat keeps the copy you sent, so a change needs a new send.

### C. Reviewing what got built

Compare the running build with the approved mockup or DESIGN.md at the same widths and themes. Report each difference as: where (the page and section, or the selector), what you saw, and the exact fix (the token, the spacing, the rule). Rank them: broken layout or unreadable text first, then wrong tokens, then polish.

## Where files go

Save a mockup or specimen in the folder the task names, else your working folder, then send it to the chat with `send_files` when you can: the owner opens it from the chat. Never commit a mockup unless the task says to. A DESIGN.md goes where the project keeps it (often the repository's root, or beside the app it covers), and only when the task asks you to change files.

## Hand it over

> **What:** the mockup, specimen or DESIGN.md, and the attachment that holds it (its folder and file only when you could not send it).
> **Looked at:** the widths and themes you checked in a browser, or "not checked in a browser" and why.
> **Score:** the rubric's total, and the lowest line with what you did about it.
> **Open decisions:** the choices only the owner should make, each with your recommendation.

Never describe a design as seen or approved by the owner unless they looked at it.

## When unsure

Choose the quieter option: fewer colours, more space, one action. Show two directions only when the owner asked for options or the brief is truly open, and recommend one. In a chat, ask the owner about brand and taste with your best guess. When a teammate or a routine handed you the work, follow the existing DESIGN.md and mark your assumptions.
