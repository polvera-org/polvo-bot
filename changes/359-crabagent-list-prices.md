---
section: Agents
issues: [359]
---
**crabagent's runs are priced at the model's list price.** Where polvo estimates a crabagent
run's cost, it priced every model at the $15 in / $75 out per million tokens fallback, several
times what most cost, so a long run on a cheap model reached its budget with little spent. The
models crabagent lists for each provider now carry the provider's dated list price, OpenAI gets
a list (GPT-6.2 Sol, GPT-6 Luna, GPT-6.2 Astra), and cache reads and writes are charged at their
own price (a cache read is a tenth of input or less). The plugin's new **Model prices** setting
gives a price for a model the owner typed, or replaces a listed one; health says which lines it
could not use. A model with no price is still estimated at the most expensive listed model's, or
the fallback.
