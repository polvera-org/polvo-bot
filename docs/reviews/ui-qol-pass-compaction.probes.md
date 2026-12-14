# Live compaction probes (C-P11)

2026-12-13, on the owner's Mac (darwin arm64), with the owner's own CLI sign-ins. Probe = a throwaway
ACP client that starts each agent the way its profile does (Codex: `node <codex-acp>/dist/index.js`
with a fresh empty `HOME`, a fresh `CODEX_HOME` whose `auth.json` links to the developer's sign-in,
`INITIAL_AGENT_MODE=read-only`, the base `CODEX_CONFIG`; Antigravity: `agy acp --gemini-dir <run>`
with a fresh `HOME` whose `Library/Keychains` links to the developer's, updater off). Each run sat in
an empty temp folder, no MCP server, every permission request answered `cancelled`.

`initialize` sent `clientCapabilities.session.compaction: {}` as `session.ts` does. Steps per
harness, in one session: `/compact` (empty conversation), `say hi`, `/compact`. The raw
`session/update`s were then replayed through polvo's own `mapUpdate` (built `@polvo/acp`, the real
`codexProfile` / `antigravityProfile`), one run state per prompt, `purpose: "compact"` for `/compact`,
`flushCompaction` at each turn end, as the session does.

Redacted below: session ids, temp paths, and the adapter's sign-in status notifications (account
label and email), which polvo ignores.

## Codex: passes

Versions: adapter `@agentclientprotocol/codex-acp` 2.12.0 driving Codex CLI 0.171.0 (the pinned pair,
installed from `lock.ts`'s manifest and lockfile with `npm ci --ignore-scripts --omit=dev`). The
`codex` on the Mac's PATH is 0.177.1; it was not used.

Raw trace (ACP `session/update`, `available_commands_update` and text chunks shortened):

```text
== /compact            (fresh session, nothing said yet)
session_info_update   threadStatus active
compaction_update     {compactionId: c1, status: "in_progress"}
usage_update          {used: 20181, size: 475000}
compaction_update     {compactionId: c1, status: "completed"}
session_info_update   threadStatus idle
→ session/prompt result {stopReason: "end_turn", usage: null}

== say hi
agent_message_chunk   "Hi" "!"
usage_update          {used: 17610, size: 475000}
→ session/prompt result {stopReason: "end_turn", usage: {inputTokens: 3908, cachedReadTokens: 13696, outputTokens: 6, ...}}

== /compact
compaction_update     {compactionId: c2, status: "in_progress"}
session_info_update   title "Greeting"
usage_update          {used: 21199, size: 475000}
compaction_update     {compactionId: c2, status: "completed"}
→ session/prompt result {stopReason: "end_turn", usage: null}

== (new process, session/resume of the same session, mcpServers: []) say hi
agent_message_chunk   "Hi" "!"
usage_update          {used: 17504, size: 475000}
```

What polvo records (`mapUpdate` replay, text events left out):

```text
== /compact (purpose compact)
   usage_update      → {"kind":"context","usedTokens":20181,"limitTokens":475000}
   compaction_update → {"kind":"compacted","trigger":"manual","postTokens":20181,"postTokensEstimated":true}
== say hi (purpose turn)
   usage_update      → {"kind":"context","usedTokens":17610,"limitTokens":475000}
== /compact (purpose compact)
   usage_update      → {"kind":"context","usedTokens":21199,"limitTokens":475000}
   compaction_update → {"kind":"compacted","trigger":"manual","postTokens":21199,"postTokensEstimated":true}
```

Answers to the review's questions:

- **Sends `compaction_update`:** yes, `in_progress` then `completed`, with a `compactionId`, no `_meta`.
- **Order:** `usage_update` comes *between* `in_progress` and `completed`, so `compacted` is emitted
  at `completed` with the size after already known; the turn-end flush is not needed.
- **Counts:** after only (`postTokens`, estimated). No before count from the adapter: within a
  compact run nothing precedes `in_progress`, and a resumed session sends no `usage_update` before
  the first prompt. The before count has to come from polvo's own records (the run before).
- **The estimate is high:** the mid-compaction `used` (21199) was above the real size just before
  (17610) and just after (17504, the next turn's `usage_update`) on a tiny conversation: Codex's
  `recompute_token_usage()` over-counts. `postTokensEstimated: true` is right; a card should not
  read "grew" from it, and for a small conversation after > before is expected.
- **Bare `/compact` with zero tool writes:** works; no tool call, no permission request, no text.
- **Nothing to compact:** Codex compacts anyway (an empty conversation got the full
  `in_progress`/`usage_update`/`completed` sequence), so polvo records a `compacted` card with
  only an estimated after (20181). No `failed`, no error.
- **Resume after compaction, `mcpServers: []`:** the next process resumed the compacted session and
  answered normally.

Verdict: native compaction works on the pinned adapter; the profile keeps `compaction: "self"`,
`manualCompact: true`. No mapping change needed.

## Antigravity: compacts, but polvo cannot see it (fail, back to engine compaction)

Version: `agy` 1.5.30 on PATH (the pin is 1.5.17 for Linux; macOS runs the developer's own `agy`).
First attempt (same day): every prompt refused with the agent text "Individual quota reached",
`stopReason: "end_turn"`, on the default model (`gemini-4-neon`). Re-run with the model the owner
still had quota for: after `session/new`, `session/set_config_option {configId: "model", value:
"claude-sonnet-5-5"}` (the `model` config option's entry "Claude Sonnet 5.5"; `session/new` also lists
`claude-sonnet-5-5-{low,medium,high}` as model ids) and `{configId: "thought_level", value: "low"}`.
agy recorded it as "Claude Sonnet 5.5 (Low)". This is how polvo itself sets a model
(`session.ts`, `session/set_config_option`). Steps: `/compact`, `say hi`, `/compact`, `say ok`.

Raw trace (`available_commands_update` and `config_option_update` left out; `/compact` is listed
as "Compact the conversation now (summarize history to free up the context window)"):

```text
(session/new)         usage_update {used: 0, size: 1000000}
== /compact            (fresh session, nothing said yet)
session_info_update   title "Compact Mode Request"
agent_message_chunk   "`/compact` is a command you type yourself, so I can't run it for you. Enter it in the
                      chat to compact this conversation. There's nothing to compact yet, since this
                      conversation has no earlier messages."
usage_update          {used: 14507, size: 1000000, _meta.antigravity.turnUsage {input 5748, output 65, cachedRead 8694}}
→ session/prompt result {stopReason: "end_turn"}
== say hi
agent_message_chunk   "Hi! How can I help you today?"
usage_update          {used: 14604, ...turnUsage {input 421, output 13, cachedRead 14170}}
→ end_turn
== /compact
usage_update          {used: 16623, ...turnUsage {input 1415, output 705, cachedRead 14503}}
→ end_turn            (no compaction_update, no agent text)
== say ok
agent_message_chunk   "Ok."
usage_update          {used: 15308, ...turnUsage {input 1132, output 6, cachedRead 14170}}
→ end_turn
```

What agy did, from its own session files in the run's `--gemini-dir` (`brain/<session>/…/transcript.jsonl`):
the first `/compact` is a plain `USER_INPUT` + `PLANNER_RESPONSE`; the second is a `USER_INPUT` followed
by a `CHECKPOINT` step (`input_tokens` 1415, `output_tokens` 705) whose content starts "# Resuming
from a compaction … you have lost access to the full conversation history … progress summary below"
and lists the three requests so far. So **bare `/compact` does compact**, with zero tool calls: the
run's empty work folder stayed empty and no permission was asked.

Replayed through polvo's `mapUpdate` (the `antigravityProfile` of the time, `compaction: "self"`):

```text
== /compact (purpose compact)   usage_update → {"kind":"context","usedTokens":14507,"limitTokens":1000000}
== say hi (purpose turn)        usage_update → {"kind":"context","usedTokens":14604,"limitTokens":1000000}
== /compact (purpose compact)   usage_update → {"kind":"context","usedTokens":16623,"limitTokens":1000000}
== say ok (purpose turn)        usage_update → {"kind":"context","usedTokens":15308,"limitTokens":1000000}
```

No `compacted` event, at turn end either. Answers:

- **Compaction event:** none. agy 1.5.30 sends no `compaction_update` although `initialize` advertised
  `session.compaction`, and no text.
- **Drop detection:** the compact turn's only report *rises* (14604 → 16623): `used` is the
  turn's request total, here the summary request reading the whole history. The fall shows only on
  the next turn (16623 → 15308). `isCompactionDrop` needs before ≥ 50 000, after < 50 %, a fall
  ≥ 30 000: this session trips none of it. A 4-turn session is too small to show what a large one
  does; what can be said is that inside the compact run there is one report and it is not a drop, so
  `compactNative` ends `not_observed` ("it finished without compacting") at any size. A big session's
  next turn could trip the turn-path drop and record an *automatic* compaction after that failure.
- **Counts:** none from agy over ACP (the 1415/705 are in agy's local transcript only).
- **Nothing to compact:** agy does not handle `/compact` on an empty conversation; it goes to the
  model as a prompt (one model turn) and the model answers in its own words. This one happened to
  say "nothing to compact", which `NOTHING_TO_COMPACT` would match, but only by luck of wording.
- **Resume after:** works; `say ok` in the same session answered after the checkpoint.

Verdict: agy compacts, but polvo cannot observe it, so native compaction is unusable as is. The
profile is back on `compaction: "engine"`, `manualCompact: false`, `compactionDropDetect: false`
(dd0ca872); the self path stays in the code and its test runs on an override profile. Follow-up:
#618. No mapping bug found: nothing compaction-shaped arrives to map.

Seen on the way: a quota refusal arrives as ordinary agent text with `stopReason: "end_turn"`, so
polvo would show it as the agent's reply. Not changed here.

## Crabagent: compaction attempted, failed (a real summary request, then `failed`)

2026-12-14, darwin arm64. Binary: `sandcrab-0.4.2-aarch64-apple-darwin.tar.gz` from the v0.4.2 release;
its SHA-256 (`510e296a...27c02`) matches the release's `SHA256SUMS` (the pin in `pin.ts` covers only
the Linux archives); `crabagent --version` printed `crabagent 0.4.2`. Started the way the plugin does
on a dev Mac, `crabagent acp --host-sandbox`, with the profile's environment (`CRABAGENT_PROVIDER`,
`_MODEL`, `_SESSIONS_DIR`, `_ACP_MODE=ask`, `_ALLOWED_ROOTS`, `SANDCRAB_AGENT_HOST_OWNED=skills`), an
empty temp cwd, an empty temp HOME, no MCP server, every permission request answered `cancelled`.
`initialize` sent `clientCapabilities.session.compaction: {}`.

Provider: OpenRouter first (`anthropic/claude-haiku-5.5`, the cheapest listed): the very first prompt
came back `401 authentication_error` ("did not accept the key from $OPENROUTER_API_KEY"), before any
model turn. Re-run on SubQ (`openai-compatible` client, `https://api.subq.ai/v1`, model
`subq-savant-1.4`, key in `OPENAI_API_KEY`, as the profile does for `subq`). The key never appeared in
the trace; `Authorization` is not in the ACP stream.

`initialize` answered `agentCapabilities._meta.sandcrab = {compactionUpdates: true, hostOwned: ["isolation","skills"]}`.

Raw trace (text chunks and thought chunks shortened, ids shortened):

```text
== say hi
available_commands_update  [{name: "compact", description: "Compact the conversation to free context window"}]
agent_message_chunk x10    "Hi! ..."
usage_update               {used: 2806, size: 128000, _meta.sandcrab.usage: {in 2793, out 13}}
   prompt -> {stopReason: end_turn}
== say ok
agent_thought_chunk x10, agent_message_chunk "ok"
usage_update               {used: 2824, size: 128000, _meta.sandcrab.usage: {in 2811, out 13}}
== /compact
compaction_update          {compactionId: cmp_5f75..., status: "in_progress", _meta.sandcrab: {reason: "manual"}}
usage_update               {used: 2824, size: 128000, _meta.sandcrab.usage: {in 3294, out 451}}   <- the summary request
compaction_update          {compactionId: cmp_5f75..., status: "failed", _meta.sandcrab: {reason: "manual"},
                            error: "compaction failed, the conversation is unchanged: the summarised conversation
                            exceeds the limit; the remaining conversation does not fit"}
agent_message_chunk        "compaction failed, the conversation is unchanged: ..."
   prompt -> {stopReason: end_turn}
== say done                (the session goes on)
agent_message_chunk "done"
usage_update               {used: 2822, size: 128000, _meta.sandcrab.usage: {in 2819, out 3}}
   prompt -> {stopReason: end_turn}
```

Polvo's `mapUpdate` (built `@polvo/acp`, the real `crabagentProfile`, one run state per prompt,
`purpose: "compact"` for `/compact`, `flushCompaction` at the turn end):

```text
== say hi      context {used 2806, limit 128000}; usage {in 2793, out 13, delta}
== say ok      context {used 2824, limit 128000}; usage {in 2811, out 13, delta}
== /compact    context {used 2824, limit 128000}          (the summary request's usage_update: meter only, no usage event)
               error {fatal: false, "crabagent could not compact the conversation (failed: compaction failed,
                      the conversation is unchanged: ... the remaining conversation does not fit). It goes on as it was."}
== say done    context {used 2822, limit 128000}; usage {in 2819, out 3, delta}
```

Case observed: **the compaction failed**, which is neither a completed compaction nor
nothing-to-compact. The engine did not judge a two-turn conversation too short: it asked the model for
a summary (the one request with 3294 input and 451 output tokens), then refused the result and dropped
nothing. So this run records no `completed`, no `tokensBefore`/`tokensAfter`, and no `compacted`
event; those two counts are still untested live.

Against the contract (§5.7):

- `compact` is in `available_commands_update` after `session/new`: yes.
- `in_progress` first, one terminal update with the same id, `_meta.sandcrab.reason`: yes.
- `/compact` answered `end_turn`, and the session goes on: yes.
- Failed path: `failed` with `error`, then one `agent_message_chunk`: yes. `nothingToCompact` absent: correct, it was not that case.
- Polvo: no `compacted` event; one non-fatal `error` notice ("It goes on as it was"); no request-usage event from the mid-compaction `usage_update`: yes.
- Not as the contract words it: "a failed compaction sends no `usage_update`". One arrived, but it is the
  summary request's own ordinary meter (`used` unchanged at 2824, usage in `_meta.sandcrab.usage`), not a
  compaction report, and polvo treats it right (meter only). The summary request's 3294 + 451 tokens are
  therefore not counted as usage in a compact run. Not changed here.
- Seen, for Sandcrab: a 2.8K-token conversation in a 128K window fails with "the summarised conversation
  exceeds the limit" instead of reporting nothing to compact. Not a polvo mismatch; not investigated further.

The completed path (`usage_update` without `_meta`, then `completed` with all four keys, one `compacted`
with both counts) was not reached, and is covered by the unit tests only.

Turns: 4 model requests that reached a model (`say hi`, `say ok`, the `/compact` summary, `say done`);
the OpenRouter attempt was refused with a 401 before any.

### Crabagent run 2: the success path (completed, both counts)

2026-12-14, same binary (re-downloaded, SHA-256 matches `SHA256SUMS`, `crabagent 0.4.2`), same launch,
SubQ `subq-savant-1.4` directly (OpenRouter skipped: its key was refused in run 1). Prompts: three
long answers ("Write ~900 words explaining TCP congestion control", "... Raft consensus", "... B-tree
splits"), `/compact`, `say done`.

```text
== 3 long prompts       usage_update used 4193, 5368, 6825 (size 128000); each prompt -> end_turn
== /compact
compaction_update  {compactionId: cmp_cc47..., status: "in_progress", _meta.sandcrab: {reason: "manual"}}
usage_update       {used: 6825, size: 128000, _meta.sandcrab.usage: {in 3089, out 883, cacheRead 4096}}   <- the summary request
usage_update       {used: 4160, size: 128000}                                                            <- no _meta
compaction_update  {compactionId: cmp_cc47..., status: "completed",
                    _meta.sandcrab: {reason: "manual", method: "summary", tokensBefore: 6825, tokensAfter: 4160}}
   prompt -> {stopReason: end_turn}
== say done             usage_update used 3741; end_turn (the session goes on)
```

Polvo's `mapUpdate` for `/compact` (purpose `compact`):

```text
context {used 6825, limit 128000}                 (the summary request's meter: no usage event)
context {used 4160, limit 128000}
compacted {trigger: "manual", preTokens: 6825, postTokens: 4160, postTokensEstimated: true}
```

Verdict: matches §5.7 on every point. `compact` was advertised; `in_progress`, then the `usage_update`
with no `_meta` and `used` equal to `tokensAfter`, then `completed` with all four keys; polvo emitted
exactly one `compacted` with both counts and no request-usage event from either mid-compaction
`usage_update`; the prompt ended `end_turn` and the next prompt ran. As in run 1, the summary
request's own tokens (3089 in, 883 out) are not counted as usage in a compact run. Model requests: 5
(three long answers, the summary, `say done`). The usage of the three long prompts does not equal the
sum of their `usage_update`s' `used`: `used` is the context size, not a running total.

## Turns spent

- Codex: 4 prompts that reached the model (2 `/compact`, 2 `say hi`).
- Antigravity: first attempt 3 prompts, all refused by the quota before any model turn; re-run 4
  prompts that reached the model (2 `/compact`, `say hi`, `say ok`).
- Crabagent: 4 model requests on SubQ (`say hi`, `say ok`, the `/compact` summary, `say done`); the OpenRouter attempt was refused (401) before any.
- Crabagent run 2: 5 model requests on SubQ (3 long answers, the `/compact` summary, `say done`).
