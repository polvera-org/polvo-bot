# @polvo/plugin-research

The research pipeline as a kernel plugin. Each stage is a tool with a small JSON output and an automation step made from it with `nodeFromTool`. The plugin also brings a bundled routine (the research digest), an agent who writes the digest, and that agent's two skills. Enabling the plugin installs the routine switched off.

It is ported from the reference pipeline (pulse, research and dossier code). The brand-specific parts, the curation UI and the Slack posting were left out. The routine's last step posts to its own thread.

## Settings and keys

Settings are data (`src/config.ts`). Lists take one item per line.

| Field | What |
| --- | --- |
| `topics` | `id: description` per line. Used for enrichment topics, topic fit and the dossier's "why it matters". |
| `language` | `en` (default), `pt-BR`, `es`: summaries and the news edition. |
| `rssFeeds` | `name \| URL \| topic`. Free. |
| `newsSearches` | `query \| topic`, a Google News RSS search. Free. |
| `webSearches` | `query \| topic`, a Perplexity Sonar search through OpenRouter. Paid. Needs `openrouterKey`. |
| `socialSearches` | `platform kind query \| topic`. The platforms are x, youtube, tiktok, instagram and github. Paid, through DeepAPI. Needs `deepapiKey`. |
| `thoroughness` | `light`, `standard` (used when unset) or `deep`. Sets the per-run limits below. |
| `ollamaUrl`, `embedModel` | Optional embedding service. Unset: the free local embedder is used. |
| `openrouterKey` (secret, optional) | Model summaries, web searches, story checks and dossiers. Create one at openrouter.ai under Keys. |
| `deepapiKey` (secret, optional) | Social and GitHub searches. Create one at deepapi.co. |

The keys are plugin secret slots. The plugin never reads the environment. A missing key skips the paid work and does not fail the stage. The time zone is the space's own (`space.timezone`).

| Limit | light | standard | deep |
| --- | --- | --- | --- |
| Web searches per run (rotating) | 1 | 1 | 4 |
| Social searches per run (rotating) | 0 | 2 | 8 |
| Items enriched per run | 40 | 120 | 240 |
| Stories corroborated per run | 5 | 15 | 25 |
| Sonar corroborations per local day | 0 | 6 | 15 |
| Dossiers per day | 3 | 8 | 12 |

**Health** reports the configured sources, which keys are set, what is skipped without them, unreadable settings lines, and sources that have kept failing (from `rs_sources`). It makes no network call. The **Try the sources** action fetches up to three free sources and reads the DeepAPI balance, which is free. It never calls a model.

## Stages

All stages write only to the space's `rs_*` tables, through `@polvo/db/research` plus plain SQL on the same pinned client. Each one is idempotent per research run:

- `research_collect` opens or reuses a research run under `runKey`. The default key is the step's idempotency key without its attempt number, so retries share one run.
- Every later stage takes `researchRunId`.
- A finished stage stores its output in `rs_runs.summary.stages.<stage>`. Calling it again returns that output with `reused: true`, costs nothing and writes nothing.
- A stage cut short by the budget is not marked finished, so a later call can complete it.

Every paid call goes through a meter:

1. `Budget.check` runs with the call's estimate first.
2. The call runs.
3. The billed cost is recorded in whole micro-USD, or the estimate (marked `estimated`) when the provider does not report a cost.
4. If the provider definitely refused the call, nothing is recorded.

After one refusal, every later paid call in that stage is refused too. The stage keeps its free work, records `budget_refused` and moves on.

When a stage runs as an automation step there is no agent run, so each paid call is also recorded with `Budget.record({ kind: "node", ref: "research:<stage>:<key>:<n>" })`. When an agent calls a tool, nothing is recorded here, and the cost goes back as the tool's `costMicrousd`. Every tool returns its total as `costMicrousd`.

Every stage tool takes `{ researchRunId }`, except `research_collect`, which takes `{ runKey? }`. Every stage returns `{ researchRunId, stage, counts, costMicrousd, reused }`.

| Tool / step | Purpose | Cost | Keys | Default policy |
| --- | --- | --- | --- | --- |
| `research_collect` / `research.collect` | Reads every due source: feeds and news searches always, paid searches rotating per 6-hour slot. Stores new items with two-layer dedup (canonical URL, then embedding cosine ≥ 0.92 within 7 days for web items) and records each source's status. A dead source is a status, not a failure. | Sonar about $0.03 per search; DeepAPI up to $0.10 per scrape (sent as the provider cap) | openrouter (web), deepapi (social) | 2 retries, 15 min |
| `research_enrich` / `research.enrich` | Adds a summary, label, entities, topics, kind, a promo flag and quality to new items, in batches of 10. Asks for strict JSON with one retry that feeds the error back. Without the key, writes a free `basic` enrichment instead. Fails only when every batch failed. | about $0.003 per batch | openrouter (optional) | 2 retries, 15 min |
| `research_cluster` / `research.cluster` | Groups items into theme clusters (cosine ≥ 0.8, running-mean centroids, topic fit), then into stories: same URL, then near-identical headline, then embedding ≥ 0.82, then a cheap "same event?" check between 0.70 and 0.82 (at most 80 per run). Social posts join stories as reactions. | about $0.0003 per check | openrouter (optional) | 2 retries, 10 min |
| `research_corroborate` / `research.corroborate` | For the top stories, finds independent outlets: a free news search and the space's own items first, gated by headline overlap ≥ 0.4 or embedding ≥ 0.8. A paid Sonar search runs only when fewer than 2 outlets are found, within a daily allowance in the space's local day. Keeps at most 5 outlets and learns source reliability. Time-boxed to 4 minutes. | about $0.03 per Sonar search | openrouter (optional) | 1 retry, continue on failure |
| `research_score` / `research.score` | Scores each active theme (72 h) as 0.15 velocity + 0.15 traction + 0.15 novelty + 0.30 topic fit + 0.25 coverage. Velocity and traction are percentile ranks. Saves the run's top 10 to `rs_signals`, each with its story id. | free | none | 2 retries, 5 min |
| `research_dossier` / `research.dossier` | Once per local day, from 06:00: for the top corroborated stories, reads up to 3 full articles from distinct outlets (cached 7 days in `rs_item_texts`). Writes a cited dossier and validates it: a claim without a valid source id, or with a number that is not in the cited text, is dropped. If the pass produced nothing, it gives the day back. Time-boxed to 8 minutes. | about $0.02 per dossier | openrouter (required) | 1 retry, continue on failure |
| `research_markets` / `research.markets` | **Not available yet.** Declared so that graphs can name it. Returns `{ available: false, message }` and does nothing. | free | none | continue on failure |

For the up-front budget check, `estimateCost` returns the cost of the stage's first paid call (0 when the stage never pays). Each later paid call is checked on its own.

Agent tools, read-only, free, and with output marked untrusted:

- `research_stories { limit? }` returns the latest ranked stories: headline, score, outlets, links and the dossier.
- `research_read { url }` returns the readable text of one public article. It respects robots.txt and refuses private addresses.

## The routine: `research/digest`

```
core.schedule "daily 07:00"
  → research.collect
  → research.enrich      { researchRunId: {{nodes.collect.output.researchRunId}} }
  → research.cluster     (same)
  → research.corroborate (same)
  → research.score       (same)
  → research.dossier     (same)
  → core.prompt_agent    { agentId: "research/editor", prompt: "... call research_stories ..." }
  → core.send_message    { text: "{{nodes.editor.output.text}}" }   (the routine's own thread)
```

The bundle also contains:

- **Iris** (`research/editor`), with the tools `research_stories` and `research_read`.
- The skills `research/write-the-digest` and `research/check-a-story`.
- Marketplace listings (`listings`), in the same shape as `@polvo/bundles`.

The routine is installed with `installOnEnable: true` and is installed switched off. Markets are not in the graph.

## Outside services

Each outside service sits behind a small interface (`src/clients/types.ts`): `WebClient`, `PageReader`, `ChatClient` (OpenRouter), `EmbedClient` and `DeepapiClient`.

The real clients (`src/clients/http.ts`) use `fetch` and need no new dependencies:

- The web client refuses private addresses on every redirect (the SSRF guard) and caps how much it reads.
- Robots.txt is respected, with a 1-second gap between requests to the same domain.

`@polvo/plugin-research/testing` provides fakes for every client, including a scripted model that answers each prompt the stages send. All tests run offline and spend nothing.

```
createResearchPlugin({ clients?, store?, now? })   // defaults: real clients, the space's DB, the clock
```

## What was ported and what was left out

**Ported:**

- Collection from RSS, Google News, Sonar and DeepAPI, with rotation, two-layer dedup and source upkeep.
- Enrichment, theme clustering, story building and corroboration with learned reliability.
- Signal scoring and the top-10 snapshot.
- Article reading with a cache, dossiers and their validators.
- The fenced untrusted data in prompts.
- The SSRF guard.

**Changed:**

- Brand pillars became the space's topics.
- The BRT clock became the space's time zone.
- The budget adapter became the kernel `Budget` service.
- XML, readability and HTTP libraries became small built-in parsers.
- When no embedding service is set, a free local hashed embedder is the default. It cannot judge topic fit, so fit stays unknown and nothing is gated on it.

**Left out:**

- Brand logic, the curation UI and queue, and Slack posting.
- The Google News link resolver (batchexecute): undecodable Google links are skipped when reading.
- The paid DeepAPI fallback for reading articles.
- Undici IP pinning: a DNS-rebinding window remains between the guard's lookup and the connection.
- Markets (quotes, headline sentiment, story tickers). The tool is declared but not available yet.

None of these have been checked against the real services. Real-source checks need real keys and real spending, and are out of scope for this package's tests.
