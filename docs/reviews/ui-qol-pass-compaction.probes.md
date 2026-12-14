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

## Turns spent

- Codex: 4 prompts that reached the model (2 `/compact`, 2 `say hi`).
- Antigravity: first attempt 3 prompts, all refused by the quota before any model turn; re-run 4
  prompts that reached the model (2 `/compact`, `say hi`, `say ok`).
