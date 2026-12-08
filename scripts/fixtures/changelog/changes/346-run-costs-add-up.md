---
section: Agents
issues: [346]
---
**Run costs add up.** A run refused before it started (no model was asked) now records no tokens
and no cost; it was charged for its prompt. crabagent's runs store every input token the model
read, cache reads and writes included (a run showed 8 input tokens), and with OpenRouter their
cost is what OpenRouter says it billed. Where polvo estimates a run's cost, the figure from the
harness's own tokens replaces the guess made while the run went on, so the stored cost is that of
the stored tokens; it kept the higher guess before.
