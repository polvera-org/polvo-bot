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

## Antigravity: not probed (quota exhausted)

Version: `agy` 1.5.30 on PATH (the pin is 1.5.17 for Linux; macOS runs the developer's own `agy`).
Signed in: `initialize` and `session/new` succeeded (models listed). Every prompt, `/compact`
included, ended `end_turn` with only this agent text:

```text
== /compact
usage_update          {used: 0, size: 1048576}
agent_message_chunk   "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 10h9m14s.\n"
→ session/prompt result {stopReason: "end_turn"}
session_info_update   title "Compact Command Usage"
== say hi / == /compact: the same quota text, nothing else
```

So nothing about compaction is known yet: no `compaction_update` could be seen, and bare `/compact`
never reached a model. The profile is left as it is (`compaction: "self"`, `manualCompact: true`,
`compactionDropDetect: true`): the probe did not fail, it did not run. **To do:** re-run the same
three steps after the quota resets (about 10 hours after 2026-12-13 probe time).

Seen on the way: a quota refusal arrives as ordinary agent text with `stopReason: "end_turn"`, so
polvo would show it as the agent's reply to `/compact` (the run ends `ok`, nothing compacted, which
the engine treats as "nothing to compact"). Not changed here.

## Turns spent

- Codex: 4 prompts that reached the model (2 `/compact`, 2 `say hi`).
- Antigravity: 3 prompts, all refused by the quota before any model turn.
