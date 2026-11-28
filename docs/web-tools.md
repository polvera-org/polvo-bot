# Web tools: search_web and ask_web

Every agent has two tools for the live web, whatever else it is granted. Both are read tools: they
need no approval, and what they return reaches the model as untrusted content.

| Tool | Provider | What it returns |
| --- | --- | --- |
| `search_web` | Tavily | Up to 10 results (default 5): title, link (http or https only), a short snippet and a date, plus Tavily's short answer when it has one |
| `ask_web` | Perplexity Sonar Pro, through OpenRouter | An answer to a question, written from the live web, with the sources it cites |

## Keys

Each tool looks for its key in this order:

1. A key the owner saved under **Settings › Keys & logins** for the provider's host (`tavily.com`
   for Tavily, `openrouter.ai` for OpenRouter) that the calling agent may use: first a key granted
   to that agent that its run may use (so a delegated helper only uses a key its lead may use too),
   else a space-wide key granted to no particular agent.
2. The server's environment (`~/.polvo-dev-stack/polvo.env` with `pnpm dev:stack`, or
   `apps/api/.env` when running by hand):

| Variable | Used by |
| --- | --- |
| `POLVO_TAVILY_API_KEY` | `search_web` |
| `POLVO_OPENROUTER_API_KEY` | `ask_web`, and also the model router, the writing helpers and the voice calls' fast model |

On a voice call the talker can run `search_web` (and any other read tool the agent is granted)
without a run. The key is found the same way, for the agent on the call: a key granted to that
agent (the host reads the agent's granted credentials for each call and puts them on the tool's
`ctx.call`), else a space-wide key, else the server's. Its cost is spend of kind `voice` against
the agent.

With no key, the tool tells the agent web search is not set up, and the agent is told to say so and
work from what it has. Keys only ever go in an Authorization header; they are never shown to an agent
or written to a log.

Real searches cost money on your own accounts: about $0.008 a Tavily search, and typically $0.01 to
$0.03 an `ask_web` question (the budget check counts $0.03).

## Limits

| Limit | Value |
| --- | --- |
| `search_web` query | 2 to 400 characters |
| `ask_web` question | 3 to 2,000 characters |
| Title, snippet | 200, 500 characters |
| Tavily's answer, Sonar's answer | 1,000, 6,000 characters |
| Citations | 20 |
| Sonar output | 1,200 tokens |
| Provider response | 2 MB |
| Timeout | 30 s for a search, 90 s for a question |

Provider requests never follow redirects.

## Security

`ask_web` refuses a question with a link that carries a query string, a fragment, a
`user:password@` part or a scheme other than http(s). That stops injected text from making Sonar
fetch an address that smuggles data out. Plain addresses are allowed.

The accepted risk: data can still leave through path segments, or through the question or query
itself, which Perplexity and Tavily receive. The tools are read-only and always on.

Detail: [packages/web-tools/README.md](../packages/web-tools/README.md).
