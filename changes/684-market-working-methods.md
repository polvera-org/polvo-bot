---
section: Agents
issues: [684, 685, 686, 687]
---
**Four more working methods in the Market, and support files for every skill.** The Market adds
`financial-analysis` (runway, pricing, unit economics and token budgets, every figure computed by
a bundled script) for the researcher, `skill-craft` (write, trim and audit a skill, then propose
it) for the main agent, `content-strategy` for the writer and `design-direction` for the designer.
Pixel is back in the Market as that designer: it sets a visual system and shows a landing page or
an app screen as an HTML mockup before anyone builds it, and an installed Pixel is offered the
update. `update-the-docs` now also keeps the space's shared knowledge true, with a check of its
links, index and dates, and `comms-craft` and `house-voice` gain pt-BR references. A skill made
through the API can now carry its own `references/`, `scripts/` and `assets/`: create and update
take `files`, every answer lists their paths and sizes, and a run writes them beside the skill's
SKILL.md, so a skill no longer needs its files kept in the shared folder. `break-down-a-request` checks a plan
with a bundled script before handing it back, `skill-craft`'s audit warns on front matter no
loader reads and counts tokens, and the review, testing, design, research and writing skills gain
sharper checklists.
