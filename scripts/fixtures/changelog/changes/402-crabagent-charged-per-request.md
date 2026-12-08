---
section: Agents
issues: [402]
---
**crabagent's runs are charged once per model request.** Where polvo estimates a crabagent run's
cost (every provider but Anthropic and OpenRouter), it counted the whole conversation again on
every tool call, and crabagent runs an answer's tool calls in parallel: a research run firing
three searches at once was charged three times for one request, and one was stopped at its
budget after seven minutes. Each model request now counts once, from crabagent's own token count,
while the run works. The price is still the high fallback for models polvo has no price for
(#359).
