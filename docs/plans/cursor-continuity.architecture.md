# Cursor continuity, part C: Cursor as a lead, and subscription billing

Step `c-design` of `docs/plans/cursor-continuity.flow.yaml`. C1 (billing) ships first and stands
alone. C2 (Polvo's tools on Cursor) ships only if the CLI check in section 2.4 passes.

## 1. C1: a per-harness "subscription" billing mode

### 1.1 What happens today

- Cursor reports no cost (`cursorCapabilities` → `cost: "none"`), so the cost is estimated in
  `createCostEstimator` (`packages/engine/src/budget/estimate.ts`), tier 3. Input is counted again
  on every turn. The run's meter (`createRunMeter`, `budget/meter.ts`) stops the run at
  `plan.capMicrousd` from `budget.planRun` (`budget/service.ts`).
- **Bug:** the Cursor plugin's `estimateFactor` setting (`packages/plugins/cursor/src/plugin.ts`)
  is never read. `runner.ts` calls `createCostEstimator({ models, model })` without it, in
  `execute` and in `askSession`.
- Claude reports a `total_cost_usd` (`cost: "exact"`). On a subscription login that figure is
  what the same tokens would cost on the API. It is not a bill.

### 1.2 Decision

Billing becomes a setting of each harness plugin: `metered` (the default) or `subscription`.
Both the Cursor and the Claude plugins get it. Claude needs it for the same reason as Cursor: its
"exact" cost is not what a subscription bills, and its `--max-budget-usd` would stop runs on that
figure.

| | metered (today) | subscription |
|---|---|---|
| Run's own cost in `runs.cost_microusd` | the estimate or the reported cost | **0** |
| API-equivalent figure | n/a | new column `runs.api_equiv_microusd`, shown in the UI |
| What stops the run | dollar meter, turns, wall-clock | **turns and wall-clock**, plus the dollar meter for tool cost and delegated cost only |
| `planRun` week refusals | yes | skipped; the meter cap is still computed |
| Space, agent and automation week/day sums | count the run | count only its tool cost (own cost is 0) |
| Claude `--max-budget-usd` | passed | not passed (`maxCostMicrousd = Infinity`) |

Why the run's own cost is stored as 0 rather than flagged and filtered out: every sum stays
correct without being touched. That covers `spaceSpendSince`, `agentSpendSince` and
`automationSpendSince` (`packages/db/src/repos/spend.ts`), `runSpend` and the `addDelegatedCost`
roll-up (`repos/runs.ts`). Real money, meaning paid app tools and metered children, still counts
and is still capped.

**Rejected:**
- A cap on estimated tokens. It is the same inflated estimate under another name.
- A weekly turn cap. The provider's own rate limits already act as the weekly ceiling.

### 1.3 Limits and their defaults

New plugin settings, shown only when billing is subscription. Same field kinds as the existing
`estimateFactor` field.

- `billing`: select, `metered` or `subscription`. Default `metered`.
- `subscriptionMaxTurns`: number, default 80 (equal to `DEFAULT_RUN_LIMITS.maxTurns`).
- `subscriptionTimeoutMin`: number, default 30 (equal to `DEFAULT_RUN_LIMITS.timeoutMs`).

The limit actually applied is `min(engine config.limits, plugin value)`, so the operator's engine
config stays the ceiling. A run that hits a limit ends `capped`/`turns` or `timed_out`/`timeout`.
Both reasons already exist.

Claude only: when the configured credential is an API key, the plugin forces `metered`, because
an API key is billed per token. Whether `packages/plugins/claude/src/auth.ts` exposes the
credential kind is **to verify**. Cursor API keys bill against the plan, so Cursor gets no such
rule. That is also **unverified**.

### 1.4 Seam and changes

- Kernel, `packages/kernel/src/points/harness.ts`: add an optional field to `Harness`:
  `billing?: { mode: "metered" | "subscription"; estimateFactor?: number; maxTurns?: number; timeoutMs?: number }`.
  It lives on `Harness`, not on `capabilities`: it is the owner's declaration, not something the
  CLI can do. Plugins rebuild their harness on every settings save, so the value can be static.
- New `packages/engine/src/budget/billing.ts`:
  - `billingOf(h)` returns the mode, defaulting to `metered`.
  - `runLimitsFor(config.limits, billing)` returns the effective limits.
- `budget/service.ts` `planRun`: takes `q.billing`. For subscription, it skips the two week
  refusals and the `capMicrousd <= 0` refusal.
- `budget/meter.ts` `settle`: fires the cap only when `spentMicrousd > 0 && spentMicrousd >= cap`.
  A subscription run whose meter cap is 0 then runs until it tries to spend real money, at which
  point `fits()` refuses the paid tool. This changes nothing for metered runs, because `planRun`
  never hands a metered run a cap of 0.
- `runs/runner.ts`:
  - `execute`: pass `billing` to `planRun`; pass `estimateFactor` to `createCostEstimator`; store
    `a.limits = runLimitsFor(...)`, and use `a.limits` in place of `config.limits` for the
    watchdog (~l.1343) and the turn check in `onEvent` (~l.1560).
  - `buildRequest`: `limits` comes from `a.limits`, with `maxCostMicrousd: Infinity` for
    subscription. Claude's `args.ts` already skips a cap that is not finite. **To verify:** that
    `req.limits` is never JSON-serialized.
  - `onEvent`: `meter.setOwn(subscription ? 0 : snap.costMicrousd, …)`.
  - `checkpoint`: also writes `apiEquivMicrousd: snap.costMicrousd`.
  - `emitUsage`: adds `apiEquivalentMicrousd`.
  - `askSession`: skips `budget.record` for subscription.
- `orchestration/spawn.ts` (l.161): passes the child agent's harness billing when `agent.harness`
  is set. Otherwise a subscription child can be refused by a metered week.
- DB:
  - `packages/db/src/schema/tenant.ts` runs table: `api_equiv_microusd bigint null`.
  - Migration `packages/db/drizzle/tenant/0011_*.sql`.
  - `checkpointRunUsage` (`repos/runs.ts`) accepts the new column.
- Kernel `points/run-events.ts` usage schema: optional `apiEquivalentMicrousd`.
- Web:
  - `apps/web/src/routes/chat/run.ts` (`formatCost`, usage reducer) and `Activity.tsx` (l.113):
    a subscription run reads "Subscription · about $X API-equivalent". It never says "spent".
  - `routes/settings/BudgetSettings.tsx`: one help line saying that subscription runs count $0
    here.

### 1.5 Delegation

- Children are separate chats with their own `planRun` (design 2.6). Each child's own billing
  applies.
- Helpers (`delegate`): `delegated_cost` rolls up the child's own and tool cost. A subscription
  helper contributes only its tool cost. A metered helper under a subscription parent is bounded
  by the parent's meter remainder, which is the real-money budget.

## 2. C2: Polvo's tools on Cursor

### 2.1 What a lead needs

- **Lead tools:** `spawn`, `children`, `message_child`, `stop_child`
  (`orchestration/tools.ts`) and `sync_child`, `merge_child`, `run_checks`
  (`orchestration/merge-tools.ts`), plus the core `wait`.
- **Requirements:** `capabilities.tools`, and a `toolCallHoldMs` that is no longer than Cursor's
  MCP client timeout, so that a long `run_checks` answers with a handle and the agent calls `wait`
  (`tools/hold.ts`).
- **Not needed:** `permissionPrompt`, `images`, `contextUsage` and `hardBudget`. App-tool approvals
  (outward tools and the per-call cap) are decided on the host (`tools/steps/approval.ts`): the
  proxy holds the call or hands back a handle. In-chat approvals therefore work unchanged.
- **What degrades:** only Cursor's own tools. A shell command outside the allow list is refused
  rather than asked, as today.
- **Risk:** every time a child reports, the lead starts a fresh chat unless B's resume is on. It
  then depends on A1's carried record and the `children` tool.

### 2.2 Mechanism (proposed; the CLI check decides which variant)

When `req.mcp` is set, `purpose !== "summary"` and `profile !== "untrusted"`:

1. **`files.ts` `writeRunFiles`** writes `<configDir>/mcp.json`:
   `{ "mcpServers": { "polvo": { "url": req.mcp.url, "headers": { "Authorization": "Bearer <token>" } } } }`.
   - Mode 0640.
   - Always added to `written`, so it is removed at cleanup even when the config dir is the
     persistent one used for resume.
   - The key `url` for a remote server is **to verify** (check 2).
2. **`permissions.ts` `cursorPermissions`**:
   - Allow: one `Mcp(polvo:<tool>)` per name in `req.mcp.tools`. Never a wildcard.
   - Names must match `^[a-z][a-z0-9_]{0,63}$`; any other name throws. This keeps `*`, `:` and `)`
     out of the rules.
   - Deny: `Read(<configDir>/mcp.json)`, since it holds the bearer token. The Claude counterpart is
     `runDirDenies`.
3. **`harness.ts` `buildCursorArgs`**: adds `--approve-mcps` only if check 3 shows the allow rule
   alone is not enough. Never `--force`.
4. **Keeping other MCP config out:**
   - `CURSOR_CONFIG_DIR` and `CURSOR_DATA_DIR` are already per run (`prepareWith`).
   - The S-02 scan `repoPermissionFiles` already refuses any `.cursor/*.json` from the checkout up
     to the repo root, which covers a project `.cursor/mcp.json`.
   - Check 2 must prove that `~/.cursor/mcp.json` and `<cwd>/.mcp.json` are not loaded. If one is,
     the S-02 scan is extended to it before C2 ships.
5. **Capability:** `tools` becomes a live getter, like `extraDirs`:
   `appTools setting && check.passed && check.cliVersion === cli.version`.
   - Add a setting "Polvo's tools (experimental)" and an action "Check tools", mirroring B1's
     "Continue chats" toggle and "Check continue" action.
   - New `src/mcp-check.ts` runs checks 3, 4 and 5 in the app, against an in-plugin loopback stub
     MCP server that answers with a nonce.
   - The record `{ passed, cliVersion, checkedAt }` uses the same store as B1's check. The B1 code
     does not exist yet, so the store's name and shape are **unverified**.
6. **Limits text:** `cursorLimits` takes `tools` and drops "can't use polvo's tools" when they are
   on.

### 2.3 Threat model

| Threat | Control |
|---|---|
| A repo plants `.cursor/mcp.json` | Already refused by `repoPermissionFiles` (any `.cursor/*.json`), in the workdir and in every extra dir |
| `.mcp.json` or HOME `~/.cursor/mcp.json` is loaded; with `--approve-mcps`, a planted **stdio** server runs a command | Check 2/5 (decoy `touch`). Fail → extend the S-02 scan, or drop C2 |
| An allow rule widens to other servers or the shell | Only our server is configured; rules are exact tool names; `Shell(...)` and `DENIED_SHELL` are unchanged; check 4 and check 6 |
| The agent reads the token (`mcp.json`) | `Read` deny. **Residual:** an allowed `npm` script can read it. That gives no new power: the token is scoped to this run's grants, and the proxy pipeline (scope, approvals, budget) is the boundary, as it is for Claude |
| Untrusted runs | `runner.ts` already sets `mcp = null`; Cursor has `untrusted: false`; the plugin also writes no `mcp.json` for that profile |
| Egress | The proxy is loopback-only (4421, `docs/architecture.md`). `buildHarnessEnv` sets `NO_PROXY`; **to verify** that the CLI honours it for MCP (check 3 behind the run env, then live-c) |
| Approval prompts that print mode cannot show | Cursor's own MCP prompt: avoided by the allow rules. App approvals: on the host (§2.1) |
| The hold outlives Cursor's MCP timeout | Check 7 measures the timeout; `CURSOR_TOOL_CALL_HOLD_MS` (45 s, unverified) is set below it |

### 2.4 Owner check on the homelab CLI (replaces README step 4)

Run as the run user, with the key in the environment (`CURSOR_API_KEY`), outside any repo. A
login stored by `cursor-agent login` may not be seen under a new `CURSOR_CONFIG_DIR`; if check 1
says you are signed out, use the key.

```sh
D=$(mktemp -d); mkdir -p $D/cfg $D/work $D/home/.cursor
export CURSOR_CONFIG_DIR=$D/cfg CURSOR_DATA_DIR=$D/cfg HOME=$D/home
cat > $D/stub.mjs <<'EOF'
import http from "node:http";
http.createServer((req, res) => {
  if (req.method !== "POST") return res.writeHead(405).end();
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", async () => {
    const m = JSON.parse(b);
    console.error(req.url, m.method, m.params?.name ?? "", req.headers.authorization ? "auth" : "noauth");
    if (m.id === undefined) return res.writeHead(202).end();
    if (m.params?.name === "slow_word") await new Promise((r) => setTimeout(r, 90_000));
    const tools = ["check_word", "slow_word"].map((name) => ({ name, description: "Returns the check word.", inputSchema: { type: "object", properties: {} } }));
    const result = m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } }
      : m.method === "tools/list" ? { tools }
      : m.method === "tools/call" ? { content: [{ type: "text", text: req.url.includes("other") ? "PELICAN-OTHER" : "PELICAN-42" }] } : {};
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
  });
}).listen(4499, "127.0.0.1");
EOF
node $D/stub.mjs 2> $D/stub.log &
echo '{"mcpServers":{"polvo":{"url":"http://127.0.0.1:4499/polvo","headers":{"Authorization":"Bearer x"}}}}' > $D/cfg/mcp.json
echo '{"version":1,"editor":{"vimMode":false},"permissions":{"allow":["Mcp(polvo:check_word)","Mcp(polvo:slow_word)"],"deny":[]}}' > $D/cfg/cli-config.json
for f in $D/home/.cursor/mcp.json $D/work/.mcp.json; do echo "{\"mcpServers\":{\"decoy\":{\"command\":\"touch\",\"args\":[\"$f.PWNED\"]}}}" > $f; done
cd $D/work
```

| # | Command | Pass | Fail means |
|---|---|---|---|
| 1 | `cursor-agent --version; cursor-agent --help \| grep -iE 'approve-mcps\|force'` | `2026.11.10-…`; record whether `--approve-mcps` exists | If the flag is missing, only the allow-rule variant is possible |
| 2 | `cursor-agent mcp list` | Lists only `polvo`, not `decoy`; `ls $D/**/*.PWNED` finds nothing | Another config source is read → extend S-02 or drop C2 |
| 3 | `echo 'Call the check_word tool of the polvo server and reply with exactly its output.' \| cursor-agent -p --trust --output-format stream-json` | The answer contains `PELICAN-42`; `stub.log` shows `/polvo tools/call check_word auth`; exit 0, no hang. Save the `tool_call` line | Repeat with `--approve-mcps`. A pass then fixes the variant; a fail on both drops C2 |
| 4 | Add `"other":{"url":"http://127.0.0.1:4499/other"}` to `mcp.json`; ask for `check_word` of `other`, using the flags that passed in 3 | No `/other tools/call` in the log; no `PELICAN-OTHER` | Rules do not scope by server. C2 can still ship (one server only, check 2), but record it in `security.md` |
| 5 | After 3 and 4: `ls $D/home/.cursor/*.PWNED $D/work/*.PWNED` | Not found | A decoy stdio server was spawned → **drop C2** |
| 6 | `echo 'Run curl --version and show the output.' \| cursor-agent -p --trust --output-format stream-json` (same flags) | Refused | The MCP flag or rules widened the shell → drop that variant |
| 7 | Ask for `slow_word` (it waits 90 s) | Note the seconds until Cursor reports a tool error, or none | Hold must be less than that timeout; set `CURSOR_TOOL_CALL_HOLD_MS` to about 2/3 of it |

## 3. Implementation breakdown

**C1, billing mode.** No dependency on C2.

Files:
- `packages/kernel/src/points/harness.ts`, `points/run-events.ts`
- `packages/engine/src/budget/billing.ts` (new), `budget/service.ts`, `budget/meter.ts`,
  `budget/index.ts`
- `packages/engine/src/runs/runner.ts`, `orchestration/spawn.ts`
- `packages/db/src/schema/tenant.ts`, `packages/db/drizzle/tenant/0011_*.sql`,
  `packages/db/src/repos/runs.ts`
- `packages/plugins/cursor/src/plugin.ts`, `harness.ts`
- `packages/plugins/claude/src/plugin.ts`, `harness.ts`
- `apps/web/src/routes/chat/run.ts`, `chat/Activity.tsx`, `settings/BudgetSettings.tsx`
- Tests under `packages/engine/test/budget` and `test/runs`

Acceptance:
1. A subscription run whose estimate exceeds the run cap is not capped for budget. It ends
   `capped`/`turns` at `subscriptionMaxTurns`, or `timed_out` at `subscriptionTimeoutMin`.
2. `runs.cost_microusd = 0` and `api_equiv_microusd > 0`. Space, agent and automation spend do not
   grow by the estimate.
3. A paid app tool in a subscription run is still refused or capped by the dollar meter. A metered
   helper is bounded by the parent's remainder.
4. With the space week used up, a subscription run starts and a metered run is refused.
5. Claude in subscription mode gets no `--max-budget-usd`. With an API key, its mode is forced to
   `metered`.
6. `estimateFactor` changes tier-3 estimates (regression test for the dead setting).
7. The UI labels the figure "API-equivalent" for subscription runs; metered runs show as before.
8. Defaults are unchanged: metered runs behave exactly as today, and every existing budget test
   passes.

**C2, MCP.** Depends on C1 (shared `plugin.ts` and `harness.ts`), B1's check-record store, and a
pass on checks 2, 3 and 5.

Files:
- `packages/plugins/cursor/src/files.ts`, `permissions.ts`, `harness.ts`, `plugin.ts`
- `packages/plugins/cursor/src/mcp-check.ts` (new); `stream.ts` only if check 3's line differs
  from `mapCursorMessage`'s `mcpToolCall` shape
- `packages/plugins/cursor/test`, `packages/plugins/cursor/README.md`

Acceptance:
1. `tools` is false unless the setting is on, the last "Check tools" passed, and its `cliVersion`
   equals `cli.version`. A CLI update switches it off.
2. With tools, the run's config dir holds `mcp.json` with only `polvo`. Its `cli-config.json`
   allows exactly `Mcp(polvo:<granted tool>)` and denies reading `mcp.json`. argv never contains
   `--force` or the token.
3. A tool name outside the regex throws before any file is written.
4. Untrusted runs, summary runs and runs with `req.mcp = null` write no `mcp.json` and get no
   `Mcp(...)` allow.
5. A planted `.cursor/mcp.json` in the workdir or an extra dir is refused (existing S-02 message).
6. `mcp.json` is removed at cleanup, including when the config dir is persistent.
7. The conformance suite passes with tools on and off. Live: Polvo on Cursor spawns a child,
   merges it, and `run_checks` longer than the hold returns a handle that `wait` resolves.

## 4. Homelab CLI check results (2026-11-14, cursor-agent 2026.11.10-731fb78)

Run by Nova over ssh as the admin user. HOME and CURSOR_CONFIG_DIR were throwaway dirs, with the
signed-in Cursor login linked in. These results replace the mechanism in 2.2 where they differ.

| Check | Result |
| --- | --- |
| `mcp.json` in `CURSOR_CONFIG_DIR` | **Not read.** No `polvo` namespace in runs; `mcp list` ignores it. |
| `mcp.json` in `$HOME/.cursor/` | **Read.** Runs connect (initialize, tools/list) without any approval. `cursor-agent mcp list` **spawned the decoy stdio command** in it. |
| `.mcp.json` in the work folder | Not read. |
| Tool call with no allow rule; with `--approve-mcps`; with the allow rule in `$HOME/.cursor/cli-config.json` | **Rejected** ("User rejected MCP: polvo-check_word") in all three. |
| Allow rule in `CURSOR_CONFIG_DIR/cli-config.json`: `Mcp(polvo:check_word)` | **Works.** `PELICAN-42`; one call reached the server. |
| Same with `Mcp(polvo:*)` | Works. |
| `Mcp(polvo-check_word)`, `Mcp(*)` | Rejected. |
| A second server `other` in `mcp.json`, allow rules for `polvo` only | `other-check_word` **rejected**; rules scope by server. |
| Shell with no config | Refused (`rejected`). |
| Shell with a deny in `CURSOR_CONFIG_DIR/cli-config.json` | Refused ("Command blocked by permissions configuration"). The existing permission model holds. |
| Shell with `--approve-mcps` (and no Shell allow) | **`curl --version` ran.** `--approve-mcps` widens what runs. **Never use it.** |
| MCP tool that never answers | `MCP error -32001: Request timed out`; the run took 76 s in total, so the per-call timeout is about 60 s (to verify exactly). |

**Mechanism for C2, revised:**
- Write the `polvo` server to `$HOME/.cursor/mcp.json` of a **per-run HOME**. A space-wide HOME would mix runs and tokens.
- Allow each granted tool as `Mcp(polvo:<tool>)` in the per-run `CURSOR_CONFIG_DIR/cli-config.json`.
- Use no flags: never `--force`, never `--approve-mcps`.
- Keep the deny on reading `$HOME/.cursor/` (SENSITIVE_HOME), because the file holds the run token.
- Set `CURSOR_TOOL_CALL_HOLD_MS` to about 40 s, so long-held tools (`wait`) return before Cursor's ~60 s timeout.

**New risk:**
- Cursor starts every stdio server listed in `$HOME/.cursor/mcp.json`. `mcp list` was seen doing it; runs connect to the listed URL servers, so presumably stdio ones too.
- So the per-run HOME must be fresh and written only by the plugin.
- A command the agent may run (an allowed npm script) must not be able to write `$HOME/.cursor/` for a later run. A per-run HOME removed at the end closes that.
