---
section: Agents
issues: [393]
---
**Keys & logins sets where an inference key goes and how much it may be used.** Add a key has an
OpenAI choice, and a key may name more than one domain (an OpenRouter or OpenAI key only its
provider's). Each key's menu has **Domains & limits**: its domains and, for OpenRouter and
OpenAI, the most requests in a run and in a minute (200 and 60 unless set), and for OpenRouter
the most spend in a run. The screen names the variables ticked agents' runs get through polvo's
proxy (`OPENROUTER_BASE_URL` and `OPENROUTER_API_KEY`, `OPENAI_BASE_URL` and `OPENAI_API_KEY`),
which hold a token for one run: an agent never sees the key itself.
[docs/security.md](docs/security.md#the-credential-proxy-an-inference-key-used-never-held) has
the proxy's rules and what stays open.
