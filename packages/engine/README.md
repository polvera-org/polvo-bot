# @polvo/engine

Runs, sessions, the event log, the MCP tool proxy, approvals, and the safety layer they stand
on. It provides the kernel's service keys at boot (`Runs`, `Tools`, `Approvals`, `Sessions`,
`Budget`, `Intake`, `Audit`, `Redact`, `ManagedWorkspaces`, `Sandbox`, `RunNetwork`,
`RunPermissions`). Architecture sections 4 to 8 are the spec.

Imports `@polvo/kernel`, `@polvo/db`, `@polvo/workspaces`, `@polvo/base` and node builtins. No fastify, no
plugin, no `@polvo/shared`.

## Layout

Each area is a folder under `src/` with its own `index.ts`. `src/index.ts` re-exports each
folder with one line. A new area adds a folder, a line and its group in `ENGINE_AREAS`
(`eslint.config.js`); it never exports from inside another area's folder. Tests live in
`test/<area>/`.

Groups import one way, checked by the lint rule `polvo/engine-areas`: safety imports no area,
not even another safety area; the run environment and harness operations import safety; the core
imports safety and the run environment, never product or harness operations; product imports
everything but harness operations. The imports that break this today are listed in `except`
beside the groups, each with its reason; none starts in the core or in safety (the rule's tree
test fails on one). The core reaches product code only through the extension point (`pullRequests`
below).

| Folder | Group | What |
| --- | --- | --- |
| `src/secrets/` | safety | Credential storage, envelope encryption, slots |
| `src/redact/` | safety | The redactor, streaming redaction, log sinks |
| `src/budget/` | safety | Caps, the cost estimator, the run meter, `Budget` |
| `src/egress/` | safety | The CONNECT-only egress proxy and its policy |
| `src/core/` | core | Config, injected deps, data-dir layout, errors |
| `src/events/` | core | The run event log and the live hub |
| `src/runs/` | core | `Runs`: start, resume, stop, limits, cost, folding |
| `src/threads/` | core | Threads, segments, commands, compaction, presence |
| `src/sessions/` | core | `Sessions`: working folders and session actions |
| `src/tools/` | core | `Tools`: pipeline, MCP proxy, held calls, `permission` |
| `src/approvals/` | core | `Approvals` |
| `src/routing/` | core | The router hook (types only) |
| `src/intake/` | core | `Intake`: channel messages |
| `src/audit/` | core | `Audit` |
| `src/recovery/` | core | What a restart interrupted |
| `src/work/` | core | The work watcher: `session_work` as GitHub has it, and the sweep of `run_egress` |
| `src/extension/` | core | EXTENSION POINT for host tools and run hooks |
| `src/compose/` | core | `createEngine`: wires all of the above |
| `src/publish.ts` | core | Publishing an agent's fix of an unvetted change (the GitHub plugin's fix checks) |
| `src/workspaces-service.ts` | core | Workspaces a plugin owns, provided as the `ManagedWorkspaces` service |
| `src/sandbox/` | run environment | Sandbox slots: repository code (a fix's checks) run as a slot uid in a copy, with a network namespace of its own |
| `src/isolation/` | run environment | The boot self-test of the walls; `isolationProof`, the launcher's capabilities it proves (design 9.3) |
| `src/computer/` | run environment | The agent's computer: the credential broker, the tools a computer run is not offered, the egress log |
| `src/testdb/` | run environment | A test database per run slot (`POLVO_TEST_PG_URL`) |
| `src/harness-install/` | harness operations | Installs the pinned harness CLIs and npm adapters under `/opt/polvo-harness` in the container: download, signature, pinned hash or lockfile integrity, atomic `current` switch |
| `src/harness-login/` | harness operations | Signs a harness CLI in from the app: the CLI's own login command as the reserved sign-in uid; a token recipe (Claude) or a file recipe (Codex, Antigravity) |
| `src/delegation/` | product | The `delegate` host tool (registers through `src/extension/`) |
| `src/orchestration/` | product | Leads and children: the lead's tools, reports, merges, the review queue (registers through `src/extension/`) |
| `src/proposals/` | product | Pull request proposals: a chat's branch, pinned at a commit, that goes out once the owner approves it |
| `src/checks/` | product | The folder's check command (`createChecks`) |
| `src/queue/` | product | The review queue: everything that waits on the owner, in one ordered list |

Tests that need a database run on SQLite with `POLVO_TEST_DB=sqlite` (no server), or on Postgres
from `TEST_DATABASE_URL` (else `POLVO_TEST_DATABASE_URL`, which a run slot provides), and skip
(saying so) with neither:

```sh
POLVO_TEST_DB=sqlite pnpm --filter @polvo/engine test
docker exec polvo-pg createdb -U polvo polvo_engine_safety   # once
TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_engine_safety pnpm --filter @polvo/engine test
```

---

## Safety

Four parts, each usable on its own. Wired together at boot like this (the composition root,
`apps/api/src/compose.ts`, owns it):

```ts
import { Budget, Redact } from "@polvo/kernel";
import {
  createSecretRedactor, createCredentialStore, createBudgetService,
  createEgressProxy, masterKeyFromEnv, pinoRedactHooks,
} from "@polvo/engine";

const redactor = createSecretRedactor({ hostEnv: process.env });       // one per process
const credentials = createCredentialStore({ masterKey: masterKeyFromEnv(process.env), redactor });
const budget = createBudgetService();
const egress = createEgressProxy({ port: 4422 });                       // 127.0.0.1 only
await egress.listen();

const kernel = createKernel({ ..., secrets: (space, pluginId) => credentials.pluginSecrets(space, pluginId) });
kernel.services.provide(Redact, redactor);
kernel.services.provide(Budget, budget);
// on every space open:  await credentials.loadSpace(space)
// pino:                 pino({ hooks: pinoRedactHooks(redactor) })
```

### Secrets (`src/secrets/`)

AES-256-GCM under a per-space key derived by HKDF-SHA256 from `CREDENTIALS_MASTER_KEY` (64 hex,
host env only). AAD is `<space id>:<credential id>`, so a ciphertext moved to another space or
row does not decrypt. Ported from ref-a's `credentials/crypto.ts`.

```ts
interface CredentialStore {
  readonly configured: boolean;                  // false without a master key
  list(space, { pluginId? }): Promise<CredentialMeta[]>;   // metadata only, works without a key
  get(space, id): Promise<CredentialMeta | null>;
  create(space, { label, secret: SecretValue, notes?, config?, allowedHosts? }): Promise<CredentialMeta>;
  update(space, id, { label?, notes?, config?, allowedHosts?, secret? }): Promise<CredentialMeta | null>;
  delete(space, id): Promise<boolean>;
  setSlot(space, { pluginId, slot, secret, label? }): Promise<CredentialMeta>;  // PLG-9
  clearSlot(space, pluginId, slot): Promise<boolean>;

  withSecret(space, id, fn: (s: SecretValue) => Promise<T>): Promise<T>;   // THE decrypt path
  withGitAuth(space, id, fn: (a: GitAuth) => Promise<T>): Promise<T>;      // clone, fetch, push
  withProxyAuth(space, id, host, fn: (a: ProxyAuth) => void): Promise<void>; // credential proxy, one request
  pluginSecrets(space, pluginId): PluginSecrets;                            // createKernel({ secrets })
  toolSecrets(space, pluginId, granted: string[] | "plugin_slots"): PluginSecrets;  // ToolCallContext.secrets
  checkGrant(space, { pluginId, slots, granted }): Promise<GrantCheck>;     // pipeline step 2
  loadSpace(space): Promise<number>;  unloadSpace(spaceId): void;          // redactor
}
```

- Plaintext exists only inside a callback. `withSecret` stamps `last_used_at` in the same
  transaction as the decrypt, so a failed decrypt leaves no stamp.
- **A callback that returns its own secret is refused** (`SecretLeakError`): a string or JSON
  result containing the value (at least 6 characters) throws instead of reaching a tool result,
  an event or a prompt (SAFE-2, AGT-6).
- `checkGrant` resolves a tool's `credentialSlots` to credential ids and answers
  `{ ok: true, credentialIds, unset }` or `{ ok: false, missing, unset }`. `missing` names slots,
  never values. An unset slot is not a refusal; the tool fails on `use` if it needs it.
- `withProxyAuth` (#330) re-reads the row on every call and checks before it decrypts: a plugin's
  key, or one whose secret is not one header value (`basic`, an SSH key), is `wrong_type`; a host
  the key's `allowedHosts` does not name (or no list) is `host_not_allowed`. After the decrypt it
  checks the host again on the row it opened. `fn` gets `authorization: Bearer <key>` for one
  request and returns nothing.
- `toolSecrets(..., granted)`: `has` is false and `use` throws `CredentialNotGrantedError` for a
  slot whose credential is not granted. `"plugin_slots"` grants the plugin's own slots (a tool node).
- Every write reloads the space's values into the redactor. Call `loadSpace` when a space opens.
- Errors carry a `code`: `not_configured` (routes answer 503), `decrypt_failed`, `not_found`,
  `slot_empty`, `not_granted`, `wrong_type`, `secret_leak`. None carries a value.
- Git auth: `ssh_key` → key (with `config.knownHosts`); `token`, `bearer`, `api_key` → HTTPS token
  with `config.username` (default `x-access-token`); `basic` → user name and password.

### Redaction (`src/redact/`)

`createSecretRedactor({ hostEnv?, secrets? })` implements the kernel's `Redactor` and is the
`Redact` service. Ported from `cib:packages/redact`.

```ts
interface SecretRedactor extends Redactor {        // redact, redactJson, isSensitivePath
  setSource(key, values, { minLength? }): void;    // replaces one named source
  clearSource(key): void;
  refreshDotenv(...dirs): Promise<void>;          // .env* values of a checkout (run start and end)
  forgetDotenv(...dirs): void;
  redactError(err): string;                        // "Name: message", redacted, never the stack
  ranges(text): Range[];  spans(text): Span[];
  maxLiteralLength(): number;  count(): number;
}
createStreamRedactor(redactor, { maxHold? }) -> { push(chunk): string; flush(): string; held(): number }
redactingLogger(log, redactor): Logger
pinoRedactHooks(redactor)                          // pino({ hooks })
```

- **Literal sources**: `credentials:<spaceId>` (the store), `dotenv:<dir>`, `host-env` (the API's
  own env: master key, database password), `fixed`. Literals under 8 characters are ignored
  (6 for `.env` values). Each literal is also matched URL-encoded and JSON-escaped. In
  `host-env` and `dotenv`, polvo's own plain settings (`POLVO_SETTINGS` in
  `src/redact/sources.ts`: `POLVO_WORKSPACE`, ports, pools, addresses) and known safe names
  (`BENIGN_NAME` there: `NODE_ENV`, `APP_ENV`, `HOST`, `PORT`, `LOG_LEVEL`, `AWS_REGION`, …; none
  with `KEY`, `TOKEN`, `SECRET`, `PASS`, `AUTH`, …) are never literals; a password inside one of
  their URLs still is.
- **Shapes**: PEM private keys (also truncated), `Authorization:` values, `Bearer …`, URL
  passwords, `password=`/`api_key:`/`client_secret` pairs, and vendor shapes (`sk-`, `ghp_`,
  `github_pat_`, `xox?-`, `xapp-`, `glpat-`, `AKIA…`, `AIza…`, `hf_`, `npm_`, JWTs). Labels stay:
  `Authorization: Bearer [redacted]`.
- `redactJson` redacts every string and key, and masks the string value of a sensitive key
  (`password`, `token`, `apiKey`, `authorization`, `privateKey`, `cookie`, …) whatever it looks
  like. Cycles become `"[circular]"`, errors `{ name, message }`.
- The kernel's `redact(text)` has no space argument, so the redactor is process-wide and masks
  every space's secrets in every space's text.
- **Streaming.** `createStreamRedactor` holds back the tail of what it has seen (at least the
  longest literal minus one, the last two words, an open PEM block) and never releases part of a
  match, so a secret split across chunks is still masked. Property-tested on random splits;
  output equals one-shot redaction. `maxHold` (default 8192) bounds what is held.
- `isSensitivePath`: `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`-style keys, `.netrc`,
  `.npmrc`, `.pgpass`, `.git-credentials`, `credentials(.json|.yaml|…)`, service-account JSON,
  and anything under `.ssh/`, `.gnupg/`, `.aws/`. Not `credentials.ts`.

### Budget (`src/budget/`)

Integer micro-USD everywhere. Spend is computed from the database (`@polvo/db` spend repos), not
kept in a ledger. Defaults come from `space_settings`; an agent's `run_cap_microusd` and
`week_cap_microusd` and an automation's `daily_cap_microusd` override them when not null.

```ts
interface EngineBudget extends BudgetService {
  check(space, { agentId?, estimateMicrousd }): Promise<{ ok: true } | BudgetRefusal>;  // kernel
  record(space, { kind, microusd, estimated, ref? }): Promise<void>;                    // kernel
  caps(space, { agentId?, automationId? }): Promise<ResolvedCaps>;
  usage(space, { agentId? }): Promise<BudgetUsage>;
  planRun(space, { agentId, parentRemainingMicrousd? }): Promise<RunPlan | BudgetRefusal>;
  checkAutomation(space, { automationId, estimateMicrousd }): Promise<{ ok: true } | AutomationRefusal | BudgetRefusal>;
  needsCallApproval(space, estimateMicrousd): Promise<boolean>;
}
createCostEstimator({ models, model, estimateFactor? }) -> { seed(text); observe(ev: HarnessEvent); snapshot(): CostSnapshot }
createRunMeter({ capMicrousd, onCap?, warnAt?, onWarn? }) -> { setOwn; addTool; addDelegated; fits; state }
BUDGET_END = { state: "capped", endReason: "budget" }
describeRefusal(refusal, timezone, { estimated? }) -> "The space's weekly budget ($20.00) is used up. It resets Mon 16 Nov, 00:00 (UTC)."
```

- **Weeks** start Monday 00:00 in the space's time zone; `resetsAt` is the next Monday, computed
  in the space's time zone so DST is right. Automation days start at 00:00 likewise.
- **`check`** refuses `space_week` or `agent_week` when the cap is used up or the estimate would
  cross it. It never refuses on the per-call cap: above it a tool needs **approval**
  (`needsCallApproval`), as pipeline step 5 says. `run` is refused by `planRun`, not `check`.
- **`planRun`** refuses a used-up week, else returns the run's live cap: the least of the run cap,
  what is left of the agent's week and the space's week, and (for a delegated child) the parent's
  remainder, with the `binding` that decided it.
- **Estimator**, three tiers (architecture 4.3): `reported` (cost events; `estimated` as the
  events say), `tokens` (usage × the model's price; `estimated: true`), `engine` (context growth:
  every turn re-reads the running character count ÷ 4, output = assistant characters ÷ 4, × price
  × the plugin's estimate factor; `estimated: true`). A model without a price uses the most
  expensive price the harness lists; a harness with no prices uses `FALLBACK_PRICE` ($15/$75 per
  MTok). Every conversion rounds up. Until the harness shows the model at work (any event but
  `conversation` and `error`), the `engine` tier counts 0 tokens: a run refused or failed before
  it started costs nothing. `snapshot().estimated` is the label to carry to `usage` events,
  `runs.cost_estimated` and the report. `snapshot().tier` says which tier the figure came from;
  the usage tier is `requests` while only `usage` deltas (one per model request) have come, and
  `tokens` once the harness sends its `total`, which replaces them.
- **Run meter**: own + tool + delegated; fires `onCap` once with `BUDGET_END`, `onWarn` once at
  80 %. `setOwn(microusd, estimated, tier)` ranks the sources `engine` < `requests` < `tokens` <
  `reported`: a
  better source replaces the run's own figure, lower or not; the same or a worse source only raises
  it (a fresh-chat retry's new estimator on top of the first attempt's figure). A cap once reached
  stays reached. `addDelegated` takes a negative change too: when a child's figure comes in lower,
  the difference is taken off its ancestors (live meters stop at 0).
- **Billing mode** (`src/budget/billing.ts`). Each harness plugin has a Billing setting, shown on
  its page in Settings › Plugins, as `Harness.billing`. Default and when unset: **pay per use**
  (`metered`), which works as everything above says. With **subscription**:
  - The run's own cost is stored as 0 in `runs.cost_microusd`, so every week and day sum stays
    right. The figure the same tokens would cost at API prices is kept in
    `runs.api_equiv_microusd` (migration `0012_subscription_billing`) and the chat shows "Subscription
    · about $X API-equivalent". Paid tools and metered helpers still count, and the dollar meter
    still caps them.
  - Turns and time stop the run instead: the plugin's "Subscription: most turns per run" (default
    320) and "Subscription: longest run, in minutes" (default 120). The engine's own limits stay the
    ceiling: the lower one applies (`runLimitsFor`). The run ends `capped` or `timed_out`.
  - `planRun` never refuses it for a used-up week (the week is counted in dollars, and this run
    adds none). A pay-per-use run in the same space still is refused. There is no weekly turn cap.
  - Claude Code gets no `--max-budget-usd` (`harnessCostCap`). **Claude Code on an API key is
    always pay per use**, since an API key is billed per token: subscription counts only while the
    plugin knows the sign-in is not an API key (a `claude setup-token` token, or your own sign-in in
    development). Cursor has no such rule.
  - A child chat is planned with its own agent's harness billing (`billingQuery`).
  - `estimateFactor` (Cursor's setting) scales the engine's estimate for a harness that reports no
    cost. It is applied now; before this release the setting was read nowhere.

### Egress proxy (`src/egress/`)

The CONNECT-only forward proxy of architecture 7.4, wall 3. The harness gets
`HTTPS_PROXY=egress.proxyUrl(runToken)` through `buildHarnessEnv({ proxyUrl })`.

```ts
createEgressProxy({ host?, port?, ports? = [443], resolve?, addressAllowed?, connectTimeoutMs?,
                    dnsTimeoutMs?, maxTunnelsPerRun? = 64, onDecision?, log? }) -> {
  listen(): Promise<{ host, port }>;
  grant(token, policy: EgressPolicy): Disposable;    // at run start
  revoke(token): void;                                // at run end; closes the run's tunnels
  proxyUrl(token): string;                            // http://polvo:<token>@127.0.0.1:<port>
  tunnels(): number;  close(): Promise<void>;
}
egressPolicy({ runId, network: "off" | "on", modelHosts, extraAllow? }): EgressPolicy
normalizeHostPattern(raw): string | null             // a host name or *.domain, normalized; null if neither
```

Per CONNECT: a live egress token in `Proxy-Authorization` (Basic `polvo:<token>` or Bearer), else 407;
an allowed port, else 403; the name passes the policy (network off: `modelHosts` plus
`POLVO_EGRESS_ALLOW`, `*.domain` for subdomains; network on: any name), and LAN or tailnet names
(`localhost`, `*.local`, `*.internal`, `*.ts.net`, single labels, …) are refused in both modes;
then the name is resolved **once**, **every** answer must be public unicast (no private, loopback,
link-local, CGNAT/tailnet `100.64.0.0/10`, ULA/tailnet `fd7a:115c:a1e0::/48`, multicast,
documentation; IPv6 forms that embed IPv4 are judged by the IPv4), and the tunnel connects to the
first answer **by IP**. Nothing is resolved again, so DNS rebinding between check and connect
cannot reach a private host. Plain HTTP requests get 405. `onDecision` sees every CONNECT,
allowed or refused, with the run id and never the token.

**On macOS development this proxy is built and tested, but nothing enforces it.** Wall 3 is the
nftables rule of `deploy/workspace/polvo.nft` that drops the harness users' traffic except to loopback ports
4421 and 4422. On a Mac with `POLVO_ISOLATION=none` there is no such rule and no separate user: a
harness that ignores `HTTPS_PROXY`, or a `curl --noproxy '*'` inside it, reaches the network
directly. Starting the proxy there only exercises the code path; it is not a boundary.

### Credential proxy (`src/egress/model-proxy.ts`, #330)

An inference key granted to an agent (OpenRouter, OpenAI: `matchCredentialProxyProvider` and
`CREDENTIAL_PROXY_SPECS` in `@polvo/base`) is attached host-side by the model proxy's listener on
`127.0.0.1:4423` (`POLVO_MODEL_PROXY_PORT`); the run never holds it. The harnesses' own model grants
(S-01, `polvo-run-…` tokens) stay on the root paths (`/v1/messages`, `/v1/chat/completions`,
`/v1/responses`). A key's grant is mounted under `/cred/<grantId>/…`, and a second allowed domain
under `/cred/<grantId>/@<host>/…`; `<grantId>` is 16 random hex characters and its token is
`polvo-cred-<64 hex>`, bound to it.

| Run env | Value |
| --- | --- |
| `OPENROUTER_BASE_URL`, `OPENROUTER_API_BASE` / `OPENAI_BASE_URL`, `OPENAI_API_BASE` | `http://127.0.0.1:<port>/cred/<grantId>/v1` |
| `OPENROUTER_API_KEY` / `OPENAI_API_KEY` | the grant's `polvo-cred-…` token |

Per request: the grant id and token (SHA-256, `timingSafeEqual`); no `..`, `%2e`, `%2f`, `\`, NUL
or absolute URI; `withProxyAuth` for the host; `isProxyRouteAllowed` (account paths always refused
with 403, then the key's `config.proxy.allowedRoutes` or the provider's defaults); the caps of
`CREDENTIAL_PROXY_DEFAULTS` unless the key's `config.proxy` sets its own (200 requests a run, 60 a
minute, 8 at a time, 32 MiB bodies, an optional OpenRouter spend cap); then the S-01 upstream rules
(`https`, DNS once, public addresses only, pinned lookup, client auth headers dropped). Redirects are
never followed. OpenRouter's `usage.cost` (JSON and SSE) goes to `RunMeter.addTool` and the run's
`tool_cost_microusd`; a billed answer whose cost was not read reaches `onUsage` with a null cost
(the chat says so once per key; a key with a spend cap then refuses). Each decision is an
`EgressDecision` (`run_egress`); the first use per run, key and host is a `credential.proxy_use`
audit row.

`src/runs/credential-proxy.ts` issues a run's grants in `buildRequest` (`grantRunCredentials`):
the keys of `scope.grants.credentials`, newest per provider, minus providers whose variables the
harness keeps (`Harness.reservedEnv`) or the run's env already sets; never for an untrusted run or
a short ask; nothing when the proxy is down. The variables go into the run's env but not its
`extraEnv`, so a helper gets its own grant's, not its caller's. `req.credentialProxy` names the
proxy for a sandbox's port forward; `runContext` gets one line per key (`proxiedKeysBlock`).
`closeNetwork` revokes them (before a fresh-chat retry too): tokens refused at once, an OpenRouter
answer in flight still read for its cost for at most `CREDENTIAL_REVOKE_GRACE_MS`, which the run's
end waits for (`Active.credentialsSettled`) before its last checkpoint. `POLVO_MODEL_PROXY=off`
still starts the listener for `/cred/…`. Which runs get it, and the residual risks:
[docs/security.md](../../docs/security.md#the-credential-proxy-an-inference-key-used-never-held).

### Decisions made in implementation

1. **Cost stops end `capped` / `budget`** whichever cap bound the run (SAFE-9's wording). The
   end reason `cap` is not used by this module.
2. **`check` does not refuse on the per-call cap**; that becomes an approval (7.2 step 5). The
   kernel's `BudgetCap` `call` and `run` stay in the type for callers that refuse on them.
3. **Automation daily cap** is `checkAutomation` with its own refusal `cap: "automation_day"`,
   because the kernel's `BudgetCap` has no such member and `BudgetService.check` takes no
   automation id. `@polvo/automations` cannot import the engine, so it enforces its daily cap with
   `automationSpendSince` from `@polvo/db`; this method is for engine-side callers.
4. **Fallback price** for a harness that lists no prices: $15 input / $75 output per MTok, so an
   unpriced estimate errs high.
5. **Credential rows are created in two statements in one transaction** (insert a placeholder,
   then seal onto the returned id), because the AAD binds the id and `@polvo/db`'s
   `createCredential` does not take one.
6. **Leak guard** on every decrypt callback (added).
7. **`isSensitivePath` is narrower than cib's**: `credentials*` and `id_*` matched source files
   (`repos/credentials.ts`, `id_utils.ts`); now only key and config file names match.
8. **The redactor masks every space's secrets in every space's text**, because `redact(text)` has
   no space. Safe, and simpler than per-space instances.

### What `engine-core` wires

- `RunLog.append`: pass every event body through `redactor.redactJson` before numbering; feed
  text deltas of one message through one `createStreamRedactor` so a split secret is still masked,
  and `flush()` it on `text.done`.
- Run start: `budget.planRun` (refusal → refuse with `describeRefusal`), `createRunMeter({ capMicrousd })`,
  `createCostEstimator({ models, model, estimateFactor })`, `seed` the prompt, instructions,
  context and skills; on every `HarnessEvent`: `estimator.observe`, then `meter.setOwn(snapshot.costMicrousd,
  snapshot.estimated, snapshot.tier)`; on `onCap` stop the harness and end with `BUDGET_END`. Pass
  `RunLimits.maxCostMicrousd = plan.capMicrousd` for harnesses with `hardBudget`.
- Run start and end: `redactor.refreshDotenv(checkoutPath)`.
- Tool pipeline: step 2 `credentials.checkGrant`, step 4 `budget.check`, step 5
  `budget.needsCallApproval`, `ToolCallContext.secrets = credentials.toolSecrets(space, pluginId, grants.credentials)`,
  step 7 `redactor.redactJson` on the output, step 8 `meter.addTool` and `addRunToolCost`.
- Egress: at run start `egress.grant(token, egressPolicy({ runId, network: workspace.network, modelHosts: harness.modelHosts, extraAllow: config.egressAllow }))`
  and `buildHarnessEnv({ proxyUrl: egress.proxyUrl(token) })` unless isolation is `none`; at run
  end `revoke(token)`. The same 64-hex token as the MCP proxy is fine.
- Session actions that push: `credentials.withGitAuth(space, workspace.pushCredentialId, (auth) => workspaces.push(c, { remoteUrl, auth }))`.

---

## Core

Everything below is built by `createEngine` (`src/compose/`). Each part is a folder with a factory
that takes its dependencies, so each is testable alone; nothing reads `process.env`. The API's
config module (`apps/api/src/config.ts`, with `config/engine.ts`) parses the environment once and
builds the `EngineConfig` with `engineConfigOf(apiConfig, dataDir)`. A test builds one as
`{ ...DEFAULT_ENGINE_CONFIG, dataDir, ...over }`.

```ts
const engine = createEngine({
  config: engineConfigOf(apiConfig, dataDir), // apps/api/src/config/engine.ts
  log,
  redactor,
  credentials,
  budget,
  workspaces,
  egress, // the safety layer and @polvo/workspaces
  registry: (spaceId) => kernel.registry(spaceId),
  events: kernel.events,
  services: kernel.services,
  router, // optional, see "Router hook"
  launcher, // optional: what starts the engine's own processes, and whose capabilities() the autonomy and computer gates read; default the bound one (currentLauncher)
});
engine.provide(); // Runs, Sessions, Tools, Approvals, Intake, Audit on kernel.services
await engine.start(); // MCP proxy on 127.0.0.1, approval sweeper
await engine.openSpace(space); // secrets into the redactor, then recovery
```

Errors a caller can act on are `EngineError` with a `code`: `not_found`, `busy`, `invalid`,
`shutting_down`, `agent_unavailable`, `harness_unavailable`, `workspace_unavailable`,
`unsaved_work`, `not_a_chat`, `no_checkout`, `refused`.

### Event log and hub (`src/events/`)

One `RunLog` per run. `append(body)` does, in this order: redact (`redactJson`; text deltas of one
message go through one stream redactor so a secret split across chunks is still masked), merge
consecutive text deltas of the same message for `coalesceMs`, give the event its `seq`, store it
(`appendRunEvents`, idempotent on `(run_id, seq)`, retried), and only then publish it to the hub.
An event is never published before it is stored and never stored before it is redacted, so what
streams live is exactly what replays.

- Event types are the kernel's `runEventSchema`, nothing else. Malformed harness events are
  dropped with a warning.
- Tool calls are bounded before the redaction pass, by the rules in `src/events/tool-payload.ts`
  (each text redacted whole before it is cut): a `tool.updated` for a call that is not open, or
  past the call's 20th, is dropped; a summary keeps 200 characters; a diff keeps its changed lines
  plus 3 of context, and a file over 24 000 characters a side, past 64 000 for the call, or binary
  keeps its path only (files past the 50th are dropped); `tool.finished.output` is kept for a
  `terminal` call only, as its last 4 096 characters. A call that names a sensitive file keeps
  that path and nothing else: no diff text, no other input, no output. A terminal call whose
  command names a sensitive path as one of its words (`cat ~/.aws/credentials`) keeps its command
  but no output.
- `finish(report, status)` closes any open tool call with `tool.finished ok:false`, writes
  `report`, then the terminal `run.status`. Nothing can be appended after it.
- `engine.hub.subscribe(space, runId, afterSeq, sink)` replays stored events after the cursor and
  then follows live; the sink sees each event after the cursor exactly once, in order, whenever it
  joins. It returns `null` for a run that is not in that space. `engine.hub.read` is the replay
  alone. The hub is in memory and per process (one API process in v1).
- Text deltas reach the log a little late: the stream redactor holds back as many characters as
  the longest known secret until it can rule out a match. The held-back tail is flushed at
  `text.done`.

### Runs (`src/runs/`): the `Runs` key

`start(space, input)` with a `threadId` goes through the thread (below); without one it creates a
session outside any thread. Either way:

1. Harness and model are chosen before the run row is written (`pickHarness`): a pick by hand,
   else the segment's pinned pick, else the router hook, else the agent's default.
2. `createRun` enforces one active run per session in the database (`busy`); an idempotency key
   returns the first run.
3. The log opens with `run.status queued`, then `segment.started` (the first run of a segment
   after the first) and `router.picked` (the first run of a segment).
4. **Slots** (`slots.ts`). At most `maxRuns` (`POLVO_MAX_RUNS`, default 4, 1 to 64) harness
   processes at once, each in a numbered slot, for the whole process. The rest wait in `queued`
   in two FIFO lists: `first` and `background`. A first-class run takes any free slot; a
   background run starts only when `first` is empty, and background runs hold at most
   `maxRuns - 1` slots (1 when `maxRuns` is 1). The class comes from an extension's `planRun`
   (default `first`). A queued run writes `run.queue { ahead }` whenever the number of runs ahead
   of it changes. A delegated helper (`parent` + `shareParentWorkdir`) takes no slot and starts at
   once in its parent's slot, with exactly the parent's extra environment; if the parent has ended
   it ends `cancelled` / `parent`. The slot is freed in the `finally` of the run's task.
   The harness gets `POLVO_RUN_ID`, `POLVO_RUN_SLOT`, `POLVO_PORT_BASE` (20000 + 100 × slot) and
   what each env provider returns (`addEnvProvider`; a provider that throws adds nothing).
5. `execute`: `budget.planRun` (a refusal ends the run `capped` / `budget` with the plain
   sentence), working folder (below), the run lease on the folder, meter, estimator, watchdog, a
   64-hex run token for the MCP proxy, then `harness.start` or `harness.resume` when the segment
   has a conversation id. Under isolation, `buildRequest` grants the egress proxy a separate
   64-hex token for each attempt and puts it in `HTTPS_PROXY`. It is never the MCP token: every
   process of the run can read `HTTPS_PROXY`, so that token opens the network and nothing else.
6. Harness events are mapped to run events, cost is observed on every event, `usage` is emitted
   at most every `usageEveryMs`, and the run row is checkpointed every `checkpointEveryMs`.

Ending. The first caller of `end()` wins; every ending runs the same `finalize`:

| Cause                                                                          | State / reason                             |
| ------------------------------------------------------------------------------ | ------------------------------------------ |
| The harness reported success                                                   | `succeeded`                                |
| The harness reported failure, or died without a result                         | `failed` / `error`                         |
| Owner pressed Stop (`stop`, audited)                                           | `cancelled` / `user`                       |
| `shutdown()` (after a `restart` notice) or `closeSpace`                        | `cancelled` / `shutdown`                   |
| Wall clock, or no event for `idleTimeoutMs` while no tool call runs or is held | `timed_out` / `timeout`, `idle`            |
| Turn limit                                                                     | `capped` / `turns`                         |
| Run cap, agent week or space week crossed, at start or mid-run                 | `capped` / `budget`                        |
| The app restarted                                                              | `failed` / `restart` (written by recovery) |

More on `engine.runs` for extensions: `leaseOf(runId)` (the function `acquireRun` returned for
the run's default copy, its lease; null when not active or for a helper), `envOf(runId)` (the
extra environment the harness got), `onSlot(fn)`, `capacity()` (`{ max, running, queued }`) and
`queueAhead(runId)`.

`finalize`, in order: abort the run's signal and revoke its lease on its copy, so no new leased
action starts (`workspaces.revokeLease`); extensions' `onRunEnding`; kill the process group; revoke
the run token; drop held calls; close the browser the run left open and remove its socket dir, as
the run user (`closeRunBrowser`, which needs no token; not for a helper: its browser is its
caller's); cancel the run's pending approvals (`approval.resolved cancelled`);
**`foldAgentCommits` while still holding the lease** (`notice commits_folded`); read the diff stat
for the report; commit agent memory; final `usage`; `report`; terminal `run.status`; `finishRun`
(compare-and-set on an active row); release the lease; refresh presence; `run.finished`.

Cost: own cost from the estimator, app tool cost from the pipeline, and a child run's cost added
to every ancestor's `delegated_cost_microusd` at each checkpoint and to the ancestors' live meters,
so a parent's cap counts what its children spend.

`summarize(space, sessionId)` is the engine-compaction path: `harness.resume(summaryRequest(req))`
(read-only, no tools) and its cost recorded with `budget.record({ kind: "assist" })`. If the
harness cannot resume or answers nothing, the summary is built from the transcript instead.

`runs.ask(space, sessionId, { prompt, ref, fork?, timeoutMs?, guard? })` is one short read-only run of the
session's own conversation that answers `prompt`, or `null` (no resumable harness or conversation,
no budget, a run holds the folder, the run failed). Billed as `assist`. With `fork: true` it
continues a copy of the conversation (`RunRequest.fork`, `capabilities.fork`; Claude passes
`--resume <id> --fork-session`), so the ask never shows up in the agent's next turn; a harness
without `fork` is not asked. A fork changes nothing, so it takes no run lock and an owner message
sent meanwhile starts at once. With `fork: "prefer"` it forks where the harness can, and otherwise
resumes the conversation itself: then the ask and its answer stay in the agent's conversation (not
in the chat: the ask writes no run or message), the ask takes the folder's run lock, and it is not
started (`null`) while a run holds or waits for the folder. A run of the conversation itself stores
the conversation id the harness reports, as a turn does. `timeoutMs` caps the run. Writeups use it
with `fork: "prefer"` and `guard: "folder-unchanged"` (`src/sessions/writeup.ts`:
`createWriteups({ ask, redactor })`).

A harness with `capabilities.unaskedWrites` (Antigravity: it changes files in its folder without a
permission request, so its adapter refuses `permission: "read"`) is asked only with
`guard: "folder-unchanged"`; without it `ask` gives `null` and starts nothing, so `summarize` and
`handOver` fall back as for a harness that cannot resume. The guarded ask needs a session checkout
(a scratch chat gives `null`), takes the run lock like a resume of the conversation (`null` while a
run holds or waits for the folder), and is the summary run with `permission: "edit"`: the adapter
refuses its every request, card or not. Under the lock, before the run,
`workspaces.guardFolder(checkout)` stores the folder's state (refused, so `null`, when a file
cannot be taken). After the run, `guard.changed()`: when it lists anything, the answer is dropped,
`guard.restore()` puts those paths back and a warning lists them; when that throws, or the check
itself fails, or the run did not stop when told, the folder is left as it is, the guard's store is
kept (`kept` in the warning) and the answer dropped; `ask` then gives `AskFolderLeft`
(`{ folderLeft: true, harness }`), not `null`. Otherwise the store is removed.

A harness is never started with permissions bypassed: every chat run is `permission: "edit"`, the
summary run `"read"` (`"edit"` only for the guarded ask above, which refuses every request).

**Work without asking** (`src/runs/autonomy.ts`) is the one gate that lets a run skip its harness's
prompts; it fails closed. Condition 7 wants the run's model proxy grant, so the harness's sign-in
stays host-side. Its one exception: a harness with no model-proxy route, running on the
space's own sign-in or a stored key (`Harness.ownLoginAutonomy`, Codex and Antigravity), passes
without the grant; its agent can then read and copy that sign-in, and the space's other own
sign-ins too (below). There is no separate opt-in: the agent's switch is the consent, and the agent
editor shows `ownLoginWarning` beside it, naming the space's other own sign-ins it reaches.
Every other condition still holds (run user not root or the engine's, edit run, not untrusted or a
summary, the host's walls, folders under the data folder, process limits). The host's walls are
the launcher's `isolation` capability (`launcher.capabilities()`, read at each decision); the host
proves it from the boot self-test with `isolationProof(config, selfTest)`, whose reason for each
cause is the sentence `hostAutonomy` returns (`runs.autonomyHost()`, the line under the switch).
The agent's computer reads the `computer` capability the same way. A launcher nobody proved says
"Isolation has not been checked on this server yet." and lets nothing through. The decision carries
`ownLogin: true`, and the run log says once at start which sign-ins the agent can read and copy
(`ownLoginNotice`: its own first, then the space's other harnesses on their own sign-in).
While another sign-in is in use (a developer's login) the agent's switch is refused for that
harness (`harnessAutonomyRefusal`, `ownLoginOff`), and its plugin's `approvals: auto` is not routed
to the gate (`approvalsAskGate`). Otherwise `auto` asks the gate for every agent on that harness,
exactly as for Claude.

The run-env guard (same file, review N1/N2): every run of a space is the same user, so a run working
without asking could read another run's environment. A run with a credential in its environment
(no model proxy grant) and a run working without asking never overlap. One exception (owner's
decision, 2026-11-26, until the Sandcrab sandbox): a run whose only credential is an own sign-in
(`claim`'s `ownSignIn`, from `Harness.ownLoginAutonomy === true`) does not count as a credential.
Any run of the space that works without asking, whatever its harness, may read those. So
delegation between Codex, Antigravity and a proxied Claude works both ways. An autonomous Claude
run says nothing about it in its run log: the guard does not know which own sign-ins the space has.

| Starting run ↓ / active beside → | proxied, asks | proxied, autonomous | own sign-in, asks | own sign-in, autonomous | other credential |
| --- | --- | --- | --- | --- | --- |
| proxied, asks | starts | starts | starts | starts | starts |
| proxied, autonomous | starts | starts | starts | starts | asks as usual |
| own sign-in, asks | starts | starts | starts | starts | starts |
| own sign-in, autonomous | starts | starts | starts | starts | asks as usual |
| other credential | starts | refused | starts | refused | starts |

"Other credential" is every credential that is not an own sign-in: a raw Claude key or login with no
model proxy, a Cursor run with a stored key, Codex or Antigravity on a developer's login.
"Since the last confirmed sweep" works the same way: a run working without asking (any harness)
asks as usual when the space's run user is unconfirmed or an other-credential run ran since; an
other-credential run is refused when a run working without asking ran since. Own-sign-in runs that
ask leave nothing in that history. The sweep (`stopUidProcesses` once the space's last run ends) is
unchanged.

### Threads and segments (`src/threads/`)

Direction 2 as built. `engine.threads` is what the API calls; the kernel's `Sessions.agentThread`,
`routineThread`, `startSegment` and `Runs.start({ threadId })` go through the same code.

- **Many threads per agent.** `open(space, agentId)` is the agent's **default** thread
  (`is_default`), never ending and never archived while the agent exists, created with its first
  segment on first use. `create(space, agentId, { title?, origin?, originKey?, parentThreadId?,
  workspaceId?, protectedBy? })` makes another one: the owner's (New chat), a channel's
  (`originKey` required) or a child's (`parentThreadId` required); `protectedBy` (a plugin id)
  keeps it from being deleted. `rename`, `archive`, `unarchive` and `delete` complete it.
  `archive` refuses a default thread (`default_chat`), one with an active run (`busy`), a child's
  unless the host asks (`child_chat`), and a lead's with open children (`lead_chat`); `send` to an
  archived thread throws `archived`. `delete(space, threadId, { by })` removes a chat for good
  (`deleteChatThread`: rows in one transaction, then its checkouts, scratch and run folders
  best-effort, an audit row `thread.delete`); it refuses a routine's thread (`not_a_chat`), a
  default thread (`default_chat`), one a plugin keeps (`refused`, `reason: "protected"`), a child's
  (`child_chat`, it goes with its lead), a lead's with open children (`lead_chat`) and a busy one
  (`busy`); closed child chats under it go with it. Once the chat's agent is deleted, a default
  thread and one a plugin keeps may go, and the extensions' `orphanChatDeleting` closes the open
  children first (orchestration: `stopChild` with `discard`, so each child's work stays on its
  branch); `lead_chat` then refuses only a child that could not be closed. Two threads of one agent may run at once. A segment is one
  session: one harness conversation, one folder, one pinned harness and model.
- **A message** (`send`) starts a run in the current segment, resuming the segment's conversation
  when it has one. While a run is active the message is stored as `queued` and starts when the
  run ends, oldest first.
- **`/clear`** (`command`, kind `clear`; `compact` is the other kind, and `new` is gone) opens a
  new segment. With unsaved work in the folder it changes nothing and answers `{ ok: false,
reason: "unsaved_work", files, additions, deletions, appCommits, options: ["commit", "discard"] }`;
  call again with `decision`. A clean folder (or one just committed) is carried into the new
  segment: same path, same branch. `discard` removes it and the next run gets a fresh one. `/clear`
  also moves the thread's `cleared_before`, which hides everything earlier from `pageThread` (the
  rows stay). In a child's thread `/clear` always keeps the folder, and `changeWorkspace` throws
  `child_chat`.
- **A card on a message**: `send(..., { card })` stores it in `messages.card`, whether the run
  starts at once or the message waits. Orchestration's `child_note` uses it.
- **`onIdle(fn)`**: called after a thread's run ended and no waiting message started after it (not
  for an end by `shutdown`). Listeners start while the thread's mutex is held, so one that takes
  its own lock first keeps its place before the next run's `run.started`.
- **Workspace change** (`changeWorkspace`): a new segment in the other workspace, with the same
  unsaved-work rule. A segment in which nothing has run simply moves.
- **Model change** (`setModel`): edits the segment before its first run; after it, a new segment.
- **Divider**: the first run of every segment after the first carries `segment.started` as its
  second event, with the reason (`new`, `clear`, `compact`, `workspace-changed`), the previous
  session and, for `compact`, the summary.
- **Autocompact**, the owner does nothing in either case:
  - `compaction: "self"`: the harness's `compacted` signal becomes a `context.compacted` event.
    The segment continues.
  - `compaction: "engine"`: when a run ends with `usedTokens / limitTokens >= compactAt` (default
    0.8) the thread is flagged before the run's terminal event is written. After the run, under the
    thread's mutex, the engine asks for the summary and opens a `compact` segment seeded with it:
    same pinned harness and model, same folder whatever its state (a compaction never asks about
    unsaved work and never loses it). The summary goes in the first run's `context` (with the
    prompt), never in its instructions. A message that arrives meanwhile is stored at once, in
    order, and starts in the new segment; commands answer `busy`; the thread shows `working`.
- **Instructions and context.** `RunRequest.instructions` (`runInstructions`, `untrustedInstructions`, plus guides) holds only what is the same on every run of a session: the agent's own text, who it works for, the folder, branch and extra folders, memory, the tool lines. Harnesses send it as the system prompt each time, byte-identical, so the model's prompt cache holds. `runInstructions` ends with `SYSTEM_INSTRUCTIONS` (`system-instructions.ts`): the text of `instructions/system.md`, one markdown file of fixed text for every agent, added whatever the agent's own text says; a new section in that file is a new instruction. `RunRequest.context` (`runContext`) holds what changes per run: the time (`nowLine`), and on a fresh harness conversation the agent's memory folder and the space's `_shared/` (`memoryBlock`, `knowledgeBlock`: the folder's path, its files, and the contents of `MEMORY.md` or `INDEX.md`, the same shape when the file is missing or empty; the shared block only when that folder holds files; also on the first run after the harness compacted by itself; read as the run user, redacted, never for untrusted or summary runs), the carried summary or hand-over note and the record of earlier turns. Harnesses put it with the prompt, at its start.
- **Thread state** is derived from rows by `presence.refresh`: `waiting` (a pending approval shows
  in the thread), `working` (an active run, or a summary in flight), `error` (the last run failed,
  timed out or was capped), else `idle`. Preview and unread count are updated at the end of each
  run. Every change emits `thread.changed`.
- **Serialised per thread**: everything that changes a thread runs under a per-thread mutex, in
  arrival order, including creating the first segment.
- After a restart, queued messages stay queued. `sendQueued` and `removeQueued` are for the owner.
  `sendQueued(space, threadId, { messageId })` starts that one message only; orchestration uses it
  to start a report message left in a lead's queue, and nothing else.

### Sessions (`src/sessions/`): the `Sessions` key

Working folder of a segment, created at its first run (`workdir.ts`):

| Session                           | Folder                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| Has a workspace                   | `checkouts/<space>/<session>`: `updateBase` (best effort), `createCheckout` on its own branch      |
| No workspace                      | `scratch/<space>/<session>`: plain directory, not a repository, no network unless `scratchNetwork` |
| Carried from the previous segment | the same path as before                                                                            |

Every folder gets `.polvo/memory/<agent-slug>` linked to the agent's memory directory and
`.polvo/memory/_shared` linked to the space's shared folder (`Workdir.knowledgeDir`), and the
run's instructions say where they are. After a run, finalize commits those two folders only and
records the commit on the run when it changed the agent's folder (`recordRunMemory`,
`src/runs/memory.ts`, which also serves the owner's diff, undo and folder listing). Attachments are saved by `saveAttachment` (image types by
magic bytes) before the run that refers to them.

**Extra folders** (`agent_workspaces`, [design](../../docs/plans/multi-folder.design.md)). For a
harness with `capabilities.extraDirs`, `ensure(..., { extras: true })` also makes one checkout per
extra folder of the agent at `checkouts/<space>/<session>--<workspace>` (same mirror, user, group
and memory link as the default), recorded in `session_workspaces`, and the run gets them as
`RunRequest.extraDirs` with a "Folders you can use" line in its instructions. A folder that is not
ready is skipped with a notice. Not for helper sessions or untrusted runs. Each is leased for the
run, its `.env` values are redacted, its agent commits are folded at the end, and the network is
on only when every folder allows it. A new segment takes the rows along. Every session action
below takes an optional `workspaceId`: absent or the session's own, the default folder; otherwise
that extra checkout (`no_checkout` when there is none).

Session actions (`engine.sessions`):

| Action                       | Rule                                                                                                                                                                                                                                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`, `diff`, `diffFile` | Always allowed, also during a run                                                                                                                                                                                                                                                               |
| `commit`                     | As the owner. `busy` while a run holds the folder                                                                                                                                                                                                                                               |
| `discard`                    | Removes checkout and branch. `needsConfirm` first when there is unsaved work. `busy` during a run                                                                                                                                                                                               |
| `requestPr({ pushOnly? })`   | Refuses with uncommitted changes, with nothing to push, or with no remote. Otherwise creates an approval bound to branch, commit, remote, base, title. A chat's main folder with `openPrsUnasked` (and proposals registered, not `pushOnly`): the approval is decided at once in the owner's name |
| on approve                   | Consumes the approval, checks that branch, tip, cleanliness and remote still equal the binding, pushes with `credentials.withGitAuth`, opens the pull request, posts a system line with the link, audits. If anything changed since the card was shown nothing is pushed and the thread says so |

`post` (the kernel's) redacts text and card before storing. `prepareWorkspace` clones a
workspace's mirror and records `ready` or `error` on its row.

**Voice calls** ([docs/voice.md](../../docs/voice.md), the design is
`docs/plans/polvo-voice-calls.md`). The engine keeps a call's records; the Voice calls plugin and
the API run the call.

- `sessions.createCall` makes a session of kind `call` (harness label `polvo-voice`, outside any
  thread, origin `{ kind: "owner", userId, threadId }`); no run ever starts in it. `endCall` sets
  its end once. `listCalls`, `getCall` and `deleteCall` serve the Calls routes (`deleteCall` is
  `busy` while work from the call runs, `refuseCallDelete` in `src/threads/chats.ts`).
  `endOpenCalls` and `callsWithout` are for start-up: no call outlives the process.
- `Runs.start({ parentSessionId })` (`src/runs/start.ts`) starts a hand-off: a new `chat` session
  under the call, one level deeper, in a folder of its own. The parent must be the same agent's
  call and not ended (`not_found`, or `invalid`, with `reason` `not_a_call` or `call_ended` for the
  last two). Exclusive with
  `threadId`, `sessionId` and `checkout`.
- `Tools.invokeForCall` and `readToolsFor` (`src/tools/steps/call.ts`): the talker's lookups go
  through the same pipeline, with the agent's own grants from the database, `read` tools only
  (checked first), the call session checked (a live call of that agent, placed by the user named),
  no approval (what would need one is refused), an audit row per call and spend `voice` against
  the agent. There is no run, so a tool sees no `ctx.run`; it sees `ctx.call` instead (the call
  session, the agent, and the credential ids granted to it, from the same lookup), so a key granted
  to the agent works on a call as in its runs.
- **Carried calls** (`src/runs/carried.ts`): a run started by a person (owner or channel, not a
  helper, not untrusted, in a thread) gets the chat's uncarried calls in front of its prompt, oldest
  first, fenced as a record. Each call is its summary (the call session's `summary`, written by the
  host's fast model at hang-up, cut to `MAX_CALL_SUMMARY_CHARS`, 2 000) with a line giving its
  date, length and handed-off work and saying the full transcript is in the app. A call with no
  summary is its transcript, cut to `MAX_CARRIED_CALL_CHARS` (4 000), oldest lines first. Only the
  host's own card message (`call:<id>:card`) for a call of that chat's agent counts, and what is
  carried is read from the call session, never the chat message. A call without its transcript
  message (`call:<id>:transcript`, written last) waits. The cards are marked carried once the
  harness accepted the run. The block's intro says only what a summary attributes to the owner's
  own lines is a request, to be confirmed with the owner otherwise, and that a transcript's owner
  lines are speech to text. In the conversation record a message with a `call` card is one line,
  not the agent's words.

### Tools (`src/tools/`): the `Tools` key, the MCP proxy, held calls

**Pipeline** (`pipeline.ts`), the same for an agent's call and an automation's call. A step that
fails answers and nothing after it runs:

| #   | Step                                                                                                                                                   | Failure                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| 1   | The tool exists in the space and on this surface (`agent` or `automation`)                                                                             | `refused: unavailable`                                                   |
| 2   | Its name is in the caller's grants, and `credentials.checkGrant` passes for its slots                                                                  | `refused: grant`                                                         |
| 3   | Input validates against the tool's schema                                                                                                              | `error`                                                                  |
| 4   | `budget.check` (space week, agent week) and the run's meter                                                                                            | `refused: budget`                                                        |
| 5   | Outward tools and calls above the per-call cap need an approval: `confirm` may answer `blocked`; else an approval bound to the exact action is created | `refused: blocked`, or `needs_approval`                                  |
| 5b  | Called again with `approvalId`: it must be for this tool and origin, approved, unexpired and unused. It is consumed in the statement that checks it    | `refused: denied`, `refused: expired`, or `needs_approval` while pending |
| 6   | `execute`, with a timeout and the run's abort signal. An approved call gets `ctx.approved.binding` and acts on that, not on the second call's input    | `error` (message redacted)                                               |
| 7   | Output validates; `redactJson`; text from an `untrusted` tool is wrapped in a delimited block with a random id; text is cut at 64 KB                   | `error`                                                                  |
| 8   | Cost to the run meter and `runs.tool_cost_microusd`; an audit row for an outward tool                                                                  |                                                                          |

**Proxy** (`proxy.ts`). One HTTP JSON-RPC endpoint, `POST /mcp`, loopback only, no MCP SDK.
Methods: `initialize`, `ping`, `tools/list`, `tools/call`; notifications answer 202. The bearer
token is the run's 64-hex token: no token, an unknown token or the token of a run that has ended
answers 401. Bodies over 1 MB are refused.

- `tools/list` answers only what the run was granted, plus host tools (the extension point), plus
  `wait`, plus `permission` for a harness that can use it.
- An app tool call writes `tool.started` and `tool.finished` (origin `app`) to the run's log. A
  refusal is `{"status":"refused","reason","message"}` with `isError`, so the model reads why.
- **Approval through the proxy**: the pipeline answers `needs_approval`, the proxy writes
  `approval.requested`, waits for the decision and calls the pipeline again with the approval.
- **Held calls** (`hold.ts`): no call is held longer than the harness's `toolCallHoldMs`. Past it
  the call answers `{"status":"pending","handle","note"}` and the work goes on; the host tool
  `wait` with that handle returns the result or the same pending answer. A handle belongs to its
  run. The run's idle timer is paused while a call is held.

### The `permission` tool (`src/tools/permission.ts`, `rules.ts`)

**This supersedes architecture 7.4's "per-call approval of a harness's own shell is not possible"
for harnesses that declare the capability.** A harness with a permission-prompt tool (Claude:
`--permission-prompt-tool mcp__polvo__permission`) sends every prompt it would have shown a person
to the proxy, and the owner answers on an approval card in the thread.

- Name `permission`, host-reserved: no plugin or extension can register it, and it is never in
  `RunRequest.mcp.tools` (the list of tools the model may call). It is listed in `tools/list` for a
  harness whose `capabilities.permissionPrompt` is true (the Claude adapter sets it when it passes
  the prompt tool), and served for any run that calls it, except a run of a harness that asks
  through `RunPermissions` instead (`capabilities.hostPrompts`, ACP) without `permissionPrompt`:
  there only the model could call it. A harness with `permissionToolFor(req)` decides per run,
  once the request is built (Claude on `transport: acp`: only the runs that stay on the CLI).
- Request `{ tool_name, input, tool_use_id }`. Reply: one text block of JSON, either
  `{"behavior":"allow","updatedInput":{...}}` (`updatedInput` echoes `input`) or
  `{"behavior":"deny","message":"..."}`. There is no pending reply: the call is held open.
- An allow rule that matches answers `allow` at once with no card.
- Otherwise an approval is created (`tool: "permission"`), with a card that says what and where:
  "Mila wants to run: npm test", "Mila wants to read /etc/hosts outside its folder", "Mila wants
  to fetch https://…". Its lifetime is the smaller of the space's chat approval time and the hold
  limit. Approved: consumed, `allow`. Denied: `deny`. Hold limit reached: `deny` ("No one approved
  this in time.") and the approval is `expired`. Run ends while held: the approval is `cancelled`.
- **Always allow**: `approvals.decide(space, id, "approve", by, { remember: { scope, pattern? } })`.
  `scope: "agent"` is this agent anywhere; `"workspace"` is any agent in this workspace. The rule
  is one tool name and one subject (the command, the path, the URL). `pattern` defaults to exactly
  what was approved; it may end in one `*`, in which case the rest may not contain shell control
  characters (`; & | $ < > ( ) { }`, a backtick, a newline, a backslash) or a `..` path segment.
  So `npm run *` allows `npm run build` and not `npm run build && curl … | sh`. A pattern that does
  not cover what the card showed, or that would allow everything, is refused before the decision
  is stored and the card stays pending. The rule is stored before the waiting call wakes.
- Rules live in `engine.rules` (`list`, `add`, `remove`). Default store (`createDbRuleStore`): the
  space's `permission_rules` table. The JSON file an earlier version kept per space
  (`$POLVO_DATA_DIR/policy/<space>/permission-rules.json`) is imported the first time the space's
  rules are read, then renamed `permission-rules.json.imported`; a rule whose agent or workspace
  is gone is skipped. `createFileRuleStore` and `createMemoryRuleStore` remain. Pass `rules` to
  `createEngine` to keep them elsewhere.

### Approvals (`src/approvals/`): the `Approvals` key

The row is the truth; memory only wakes waiters.

- `request` stores the action, summary, details (all redacted) and the binding (exactly what will
  be done) with an expiry. Chat approvals live `chatApprovalMinutes`, automation approvals 24 h.
- `decide` is one compare-and-set on `pending` and unexpired: the first decision wins, every later
  call returns that result and wakes nobody. A decision that arrives after the expiry finds the
  approval `expired`.
- `consume` marks an approved approval used in the statement that checks tool, origin and state.
  An approval is used at most once.
- Expiry: a sweeper every `approvalSweepMs`, plus a timer in each `wait` at the row's own expiry.
- `list({ status, threadId, sessionId, runId, automationRunId })`: pending per space and per
  thread. `ApprovalView` adds `runId` and `threadId` to the kernel's `Approval`. A helper's
  approval (delegation) has the thread of its root run, so it is in that thread's list and keeps
  the thread `waiting`.
- The row stores its origin kind (`approvals.origin`; a session action is stored as `owner`).
- A run's approvals are cancelled when the run ends. Approvals of automations and session actions
  are not tied to a run; they survive a restart and stay answerable.
- While an approval shows in a thread the thread's state is `waiting`.
- Each approval is announced once when it leaves `pending` (`onResolved`, the kernel event
  `approval.resolved`, and `approval.resolved` in the log of the run that waits on it). A `decide`
  that finds the row past its expiry expires it and announces that, once, across processes
  (`decideApproval(...).expiredNow`).

### Router hook (`src/routing/`)

The engine does not import `@polvo/router`. `createEngine({ router })` takes a `RouterHook`:
`{ pick(space, { prompt, agent, candidates, fallback, hasAttachments }): Promise<RouterPick> }`.
The composition root wraps the router package in it. The prompt it receives is already redacted.

It is called once per segment, before the first run, unless the owner picked by hand, the run is
a delegated child whose agent has its own harness set, or there is only one candidate. A helper
whose agent has no harness set is routed on its task like any first prompt. A pick that is not among the candidates, an
answer with `skipped`, or a throw falls back to the agent's default and writes
`notice router_skipped`; a chat is never blocked on the router. The pick is pinned on the segment
and shown by `router.picked`. `RouterPick.costMicrousd` is recorded as spend of kind `router`, with the agent's id, and counts
toward that agent's week (so does a summary's `assist` spend).

### Channel intake (`src/intake/`): the `Intake` key

`receive(space, msg)`, in order: schema check; **owner gate** (a message from anyone else is
dropped and audited as `channel.rejected`); dedup on `(channelId, externalId)`; per-channel rate
limit (`intakePerMinute`); listeners registered with `listen` see it first and one that answers
`true` keeps it out of chat; the commands `stop`, `status`, `clear` (with `commit` or `discard`);
`new` or `/new` is answered with a sentence that points to New chat in the app, and starts
nothing. Otherwise `threads.send` into the thread `threadFor` picks:

1. The `origin_key`: for a top-level direct message (`place.kind === "dm"`, not
   `isThreadReply`) it is `<channelId>:dm:<placeId>`, one chat per direct message; otherwise
   `<channelId>:<conversationKey>` (a Slack thread, in a channel or under a direct message).
2. The thread with that `origin_key`, unarchived first if it was archived. It keeps its agent: a
   later change of the answering agent applies to new chats only.
3. Else a new thread of the default agent with that `origin_key` (origin `channel`). The default
   agent, each only while it names an agent with direct chat: the channel's answering agent
   (`Channel.answeringAgent`), then the space's main agent (`getMainAgent` in `@polvo/db`), then
   the first agent with direct chat. The new thread is titled
   `<channel name> DM` (for example "Slack DM") for a direct message, or with the first 60
   characters of the message otherwise. Two first messages racing on `threads_origin_key_uq` end in the
   same thread. A message with `keepChat` (Slack sets it on a direct message's top level) marks the
   new thread with the channel plugin's id (`protectedBy`): the owner cannot delete it.

The binding (`channel_bindings`) is still written for every message; it no longer picks the
thread. The run's final summary is sent back to the same conversation, redacted and cut to the
channel's length; for a top-level direct message the answer is top-level too. A run in a direct
message's own chat (`origin_key` starting `<channelId>:dm:`) answers top-level, as does a default
chat, which older bindings from before DM chats still point at. Where to send it (the
place id) is stored on the channel binding and updated when the conversation moves, so a reply
after a restart still finds it. A run the host started in a thread that is not a child's
(origin `delegation`, for example a lead woken by reports) answers in Slack only when the thread's
newest message written by a person came from a channel: top-level in the direct message for a
direct message's own thread or a default thread, in its Slack thread otherwise.

### Audit (`src/audit/`): the `Audit` key

`write` is the kernel's; `record` never throws (an audit failure is logged, it does not undo the
action). Details are redacted. Written by the engine: `run.stop`, `session.commit`,
`session.discard`, `session.pr`, `session.push`, `tool.<name>` for outward tools,
`channel.rejected`.

### Recovery (`src/recovery/`, architecture 5.5)

`engine.openSpace(space)` first calls each extension's `recoverSpace` hook, then returns
`{ runs, approvals, expired, processes? }`. Every run the database still calls `queued` or `running` and that this process is not
executing is ended, continuing its log at `last_seq + 1`: `run.status queued` if the log was
empty, `notice restart`, `approval.resolved cancelled` for what it waited on, `tool.finished
ok:false` for calls left open, `report` with the stored cost and a fresh diff stat, `run.status
failed / restart`. Expired approvals are swept and thread states recomputed. Folders, branches,
conversation ids and queued messages are untouched: the next message resumes the same
conversation in the same folder.

A graceful stop (`engine.shutdown()`) writes the same `notice restart` to each active run before
it ends it with `shutdown` (`restartNotice` in `src/events/restart.ts` is the one sentence for
both), so the notice is stored even when the `shutdownWaitMs` wait runs out. Recovery does not
write it a second time for a run whose log already has it; a run the stop ended has nothing left
for recovery to do. A run the owner had already stopped keeps its own end and gets no notice.

A harness process the host's crash left running is stopped before its run is ended. The engine
records the harness's pid (the leader of its own process group) and binary on the run row
(`runs.pid`, `runs.harness_command`) when the harness starts. Recovery sends SIGTERM to the group,
then SIGKILL after `limits.killGraceMs`, only when `ps` shows that the pid still leads its group,
that its command line contains the recorded binary, and that it started after the run row was
written. Anything else (no such process, another command, an older process, `ps` unreadable) is
left alone; there is never a kill by pid alone. Runs whose process was stopped are listed in
`processes` (absent when none). The stop is the engine launcher's `reap`
(`{ label: "run:<id>", pid, command, since, graceMs }`); the local launcher's checks above live in
`@polvo/kernel`'s `harness/local/reap.ts`.

### Extension point (`src/extension/`)

Product areas (`src/delegation/`, `src/orchestration/`, `src/proposals/`) register with the core
through `EngineExtension`, via `engine.extend(ext)`:

- `hostTools`: tools the host serves through the proxy (`delegate`). They run inside the hold
  mechanism, so `call` may take as long as a child run. `available(scope)` decides per run.
  `describe(scope)` (optional) gives the description for one run; `description` is the fallback
  when it is absent or throws.
- `recoverSpace(space)` (optional): called by `engine.openSpace` before the engine's own recovery.
  Must be idempotent; a throw is logged and the space still opens.
- `onRunEnding(scope, end)`: awaited before a run's report is written, to stop children.
- A child run: `engine.runs.start(space, { agentId, prompt, origin: { kind: "delegation",
parentRunId } }, { parent: scope, grants?, parentRemainingMicrousd?, shareParentWorkdir? })`.
  The child takes root, depth + 1 and `parent_run_id` from the scope, and its cost rolls up.
- `wait` and `permission` are reserved names.
- `planRun(space, { session, agent, origin })` (optional): asked once per run before its row is
  written. Returns `{ queueClass?, grants? }` or null; the first plan wins. Grants given by the
  caller (`internal.grants`) still come first, then the plan's, then the agent's own.
- `guide(scope)` (optional): text appended to the run's instructions. Never asked for an
  untrusted run.
- `spaceOpened(space)` (optional): called at the end of `engine.openSpace`, after the engine's own
  recovery.
- `orphanChatDeleting(space, threadId, { by })` (optional): awaited by `threads.delete` before it
  deletes a chat whose agent was deleted, outside the chat's lock. Orchestration stops and drops
  the chat's open children there. A throw refuses the delete.
- `pullRequests` (optional, one extension at most; a second one throws at `extend`): pull request
  proposals behind the owner's cards, `{ refuse, propose, approveFromCard }`. The session actions
  read it at each call, so the order of construction does not matter. The `proposals` extension
  (`createProposalExtension`, registered by `createOrchestration`) provides it. With none
  registered, "Open a pull request" is a plain card (the push and the pull request on approval,
  as "Push branch" and extra folders get), and a card bound to a proposal tells the chat the push
  did not go through.

`engine.internals` (`deps`, `spaces`, `workdirs`, `actions`) is for extensions that are part of
this package (orchestration, proposals), not for plugins. It carries no proposals service.
`actions.onPublished(fn)` is told at the end of every approved push or pull request, whether it
worked or not.

---

## What the API must call

Construction, in this order (`apps/api/src/compose.ts`):

1. `createSecretRedactor`, `createCredentialStore`, `createBudgetService`, `createWorkspaces`,
   `createEgressProxy` (+ `listen`) as in "Safety" above.
2. `createKernel({ env, secrets, … })`, `kernel.load(plugins)`. The kernel `env` handed to the
   Claude adapter must contain `POLVO_ISOLATION`, `HOME`, `USER`, `PATH`, optionally
   `POLVO_CLAUDE_BIN`, and `POLVO_BUILD_PATH`. Do **not** set `POLVO_PERMISSION_TOOL=unavailable`:
   the engine always serves `permission`.
3. `createEngine({ … })`, then `engine.extend(delegation)` if present, `await
   workspaces.assertGit()`, `engine.extend(createOrchestration(engine).extension)` and
   `kernel.services.provide(OrchestrationService, orchestration)`, `engine.provide()`,
   `await engine.start()` (which also checks the test server when `POLVO_TEST_PG_URL` is set, and
   fails when it is the live one). `provide()` registers `Runs`, `Sessions`, `Tools`, `Approvals`,
   `Intake`, `Audit`, `RunNetwork`, `RunPermissions`, `ManagedWorkspaces` and `Sandbox` (taken keys
   throw), and `Budget` (the budget service passed to `createEngine`) and `Redact` (its redactor)
   only when the host has not provided them: a host that already did keeps its own. `Credentials`
   and `Workspaces` stay the host's job.
4. Per space: `await kernel.openSpace(space)` first, then `await engine.openSpace(space)`. It runs
   each extension's recovery hook (delegation's included) before its own; calling
   `delegation.recoverSpace(space)` first as well is harmless.
5. On SIGTERM: `await engine.shutdown()`, then the kernel, then the egress proxy.

Routes:

| The owner does                 | Call                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Opens the chat with an agent   | `engine.threads.open(space, agentId)` (the default chat)                                                                                                     |
| Starts, renames, archives a chat | `engine.threads.create`, `rename`, `archive`, `unarchive`, `delete`                                                                                        |
| Sends a message                | `engine.threads.send(space, threadId, { text, origin: { kind: "owner", userId }, attachments?, idempotencyKey?, harness?, model? })` → `started` or `queued` |
| Uploads an image               | `engine.sessions.saveAttachment` first, then pass `{ path, mime }` in `attachments`                                                                          |
| Watches a run (SSE)            | `engine.hub.subscribe(space, runId, lastEventId, sink)`; replay only: `engine.hub.read`                                                                      |
| Stops a run                    | `engine.runs.stop(space, runId, { userId })`                                                                                                                 |
| `/clear`, `/compact`           | `engine.threads.command(space, threadId, { kind, by })`; on `unsaved_work` ask, then call again with `decision` (and `commitMessage`)                        |
| Changes workspace or model     | `engine.threads.changeWorkspace`, `engine.threads.setModel` (same `unsaved_work` answer)                                                                     |
| Marks a thread read            | `engine.threads.markRead`                                                                                                                                    |
| Sees or drops waiting messages | `engine.threads.queued`, `sendQueued`, `removeQueued`                                                                                                        |
| Looks at the work              | `engine.sessions.status`, `diff`, `diffFile`                                                                                                                 |
| Commits, discards              | `engine.sessions.commit`, `discard` (`{ confirm }` after `needsConfirm`). On a helper's session: `refused`, `detail.reason = "helper_session"`               |
| Pushes, opens a pull request   | `engine.sessions.requestPr` → an approval; nothing else to call after the decision                                                                           |
| Lists approvals                | `engine.approvals.list(space, { status: "pending", threadId? })`                                                                                             |
| Decides one                    | `engine.approvals.decide(space, id, "approve" \| "deny", { userId, via }, { remember? })`                                                                    |
| Manages allow rules            | `engine.rules.list`, `remove`                                                                                                                                |
| Adds a workspace               | insert the row, then `engine.sessions.prepareWorkspace(space, id)`                                                                                           |
| Stale folders                  | `engine.sessions.listStale(space)`                                                                                                                           |

Notes for composition:

- In development (`POLVO_ISOLATION=none`) harness conversations are keyed by working directory. A
  carried segment keeps its checkout path, and a resumed segment always runs in the path it
  started in; do not move checkouts.
- Scratch folders are plain directories. Nothing in the engine needs `git init` inside a harness
  sandbox.
- `runAs` is `null` when isolation is `none`. With `users`, a space without `harness_uid` /
  `harness_gid` cannot be opened; the error says so.
- The MCP proxy binds `config.mcpHost:mcpPort` (4421). Tests use port 0.

## Guarantees and where each is tested

Tests use the kernel's fake harness, a real database (Postgres, or SQLite with
`POLVO_TEST_DB=sqlite`) and real git repositories
(`test/support/engine.ts`). Database for this step:

```sh
docker exec polvo-pg createdb -U polvo polvo_engine_core   # once
TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_engine_core pnpm --filter @polvo/engine test
```

| Guarantee                                                                                                                                                                                                                                                                                                                        | Test                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Live equals replay, for subscribers joining before, during and after, and from a cursor                                                                                                                                                                                                                                          | `test/events/stream.test.ts`                                    |
| A secret in harness output (also split across chunks) or in a tool result is never stored, streamed or shown to the model                                                                                                                                                                                                        | `test/events/stream.test.ts`                                    |
| Stop, wall-clock timeout, idle timeout, turn limit, budget stop mid-run, week used up, harness crash, shutdown                                                                                                                                                                                                                   | `test/runs/lifecycle.test.ts`                                   |
| One active run per session; queueing; idempotency key                                                                                                                                                                                                                                                                            | `test/runs/lifecycle.test.ts`                                   |
| Agent commits are folded under the lease; the owner commits                                                                                                                                                                                                                                                                      | `test/runs/lifecycle.test.ts`, `test/sessions/sessions.test.ts` |
| Router hook: pick, fallback, skipped for a pick by hand                                                                                                                                                                                                                                                                          | `test/runs/lifecycle.test.ts`                                   |
| Every pipeline refusal: unavailable, surface, grant, credential slot, bad input, budget, blocked, pending, denied, expired, already used, other tool, other origin; per-call cap approval; untrusted wrapping; bad output; thrown error redacted                                                                                 | `test/tools/pipeline.test.ts`                                   |
| Proxy: 401 without the run's token and after the run; only granted tools listed; refusal visible in the transcript                                                                                                                                                                                                               | `test/tools/pipeline.test.ts`                                   |
| A call held past the hold limit completes through `wait`; denial reaches the agent; a stopped run's approval is cancelled and a late approve does nothing                                                                                                                                                                        | `test/tools/pipeline.test.ts`                                   |
| `permission`: allow, deny, always-allow (agent and workspace), rule narrowness, bad pattern refused, expiry at the hold limit, run ends while held                                                                                                                                                                               | `test/tools/permission.test.ts`                                 |
| Approval compare-and-set under 16 concurrent decisions; consumed once under 12 concurrent consumers; expiry; decision after expiry; survives another engine over the same database                                                                                                                                               | `test/approvals/approvals.test.ts`                              |
| Thread lifecycle: first message, resume, queue order, `/new` clean and dirty, `/clear`, workspace change, self-compaction, engine compaction with a message arriving mid-summary, serialised commands, one first segment under concurrent opens                                                                                  | `test/threads/threads.test.ts`                                  |
| Session actions: busy during a run, status and diff, push only as approved and only if unchanged, discard with confirmation, scratch, attachments, memory link                                                                                                                                                                   | `test/sessions/sessions.test.ts`                                |
| Recovery after a crash while running (open tool call, pending approval, unsaved file, queued message), while queued, and before the first event; automation approvals stay answerable; a live run is not an orphan; a graceful stop: the notice once                                                                             | `test/recovery/recovery.test.ts`                                |
| Intake: owner gate, dedup, listeners, commands, rate limit, redacted reply                                                                                                                                                                                                                                                       | `test/intake/intake.test.ts`                                    |
| Extension point: host tool through the proxy, child run parentage, grants and cost roll-up, thrown error redacted                                                                                                                                                                                                                | `test/extension/extension.test.ts`                              |
| `provide` with a host's own `Budget`; extension recovery hook; per-run tool description; helper routing and spend; helper approval in the root thread; helper session refused; refusal notice; rules in the database and the file import; harness permission capability; a leftover process group stopped, a mismatched one left | `test/gaps/gaps.test.ts`                                        |

The crash in the recovery tests is simulated in one process: the first engine is abandoned as it
is (nothing ended, its harness still hanging) and a second engine is started over the same
database and data directory. No process is actually killed.

## Missing in other packages

What the engine still works around:

| Package         | Missing                                                     | What the engine does instead                     |
| --------------- | ----------------------------------------------------------- | ------------------------------------------------ |
| `@polvo/kernel` | `ApprovalDraft` session actions are only `pr` and `discard` | Push-only uses `pr` with `binding.kind = "push"` |

## Deviations from the architecture

1. **Per-call approval of a harness's own tools exists** (the `permission` tool), for harnesses
   that support it. Architecture 7.4 said it was not possible.
2. **Routing happens in `start`, before the run row**, not inside the run.
3. **A budget refusal at start is a run that ends `capped` / `budget`**, so the owner sees it in
   the thread like any other ending, instead of an error from `start`.
4. **A summary's cost is spend of kind `assist`**, not a run.
5. **Discard removes the checkout and its branch.** The next run starts from the base branch.
6. **Scratch folders are not git repositories.** Status and diff answer `scratch` / `no_checkout`.
7. **Tool text is cut at 64 KB; the structured `output` is not cut.**
8. **Queued messages do not start by themselves after a restart** (5.5 says so; noted because the
   owner has to send or remove them). The one exception is a host report message waiting in a
   lead's queue (orchestration starts it at start-up).
9. **Approvals wake waiters in this process only.** A decision made by another process is seen at
   the waiter's next timer. v1 runs one API process.
10. **Discard is confirmed with a flag** (`needsConfirm` → `{ confirm: true }`), not with an
    approval row.

<!-- delegation:start (owned by the `delegation` step; edit only between these markers) -->

## Delegation

`src/delegation/` (architecture 8, DEL-1 to DEL-9). One agent hands a task to another through
the host tool `delegate`, and the host decides whether it may. It is an extension: it registers
through `engine.extend` and changes no other engine file.

```ts
const delegation = createDelegation(engine, engineOptions); // registry, budget, redactor, log, config
engine.extend(delegation); // before the first run
await engine.openSpace(space); // runs delegation.recoverSpace(space) first; calling it yourself too is harmless
```

### The tool as the model sees it

`delegate({ agent, task, context? })`. `agent` is a name, a slug or an id of an agent the
caller has a line to (`delegation_edges`); `agentId` is accepted in its place. `tools/list` shows
the tool only to a run whose agent has at least one line, and the description lists who can be
asked and what each is for (`- Name (slug): description`), then how it behaves: one helper at a
time, the helper sees only the task and context, a pending answer means `wait`.

The answer is `{ status: "done", agent, state, summary }`. `summary` is the helper's last message,
marked as a colleague's report and not as instructions; nothing of the helper's raw tool output
reaches the caller (DEL-9). A helper that failed, was stopped or reached a limit is still an
answer (`state` says which), so the caller can go on.

### Checks, in order

| Check     | Refusal `reason`  | Rule                                                                                                               |
| --------- | ----------------- | ------------------------------------------------------------------------------------------------------------------ |
| Line      | `no_line`         | The target is one of the caller's lines. An unknown name is the same refusal                                       |
| Name      | `ambiguous`       | A name two of the caller's lines share is not guessed at; the slugs are offered                                    |
| Loop      | `loop`            | No agent appears twice in the chain of handoffs, whatever the lines allow                                          |
| Depth     | `depth`           | The owner's run is depth 0; a child deeper than `maxDepth` (3) is refused                                          |
| Workspace | `cross_workspace` | A helper whose default workspace is another one than the caller's is refused. One with none works anywhere         |
| One child | `busy`            | A run has one helper at a time. An identical call joins the helper at work (below)                                 |
| Budget    | `budget`          | The caller's run has at least `minRemainingMicrousd` ($0.10) left, and the helper's and the space's week have room |
| Start     | `unavailable`     | Whatever `runs.start` refuses (no harness, a deleted agent)                                                        |

A refusal is a tool result `{ status: "refused", reason, message }`. The message is a sentence
for the model and the owner alike, with what to do next: "You can't ask Vero: no line from you to
Vero. You can ask: Mila, Pena." The owner reads it on the tool's row, and the caller's log gets
`notice delegation_refused` with the same message.

### What the helper gets

- **Grants**: the intersection of its own and the caller's, for tools and credentials
  (`intersectGrants`). Plugin slots intersect to nothing. Network and workspace are the caller's:
  the helper runs in the caller's folder under that workspace's network policy, and it cannot be
  given another one.
- **Budget**: a run cap of the smaller of its own and what the caller has left at that moment.
  Its cost is added to every ancestor's run at each checkpoint, so an ancestor's cap stops the
  whole chain.
- **Folder**: the caller's checkout (`shareParentWorkdir`). The caller holds the lease and waits
  inside the call, so the two never write at once. The helper's commits are folded at the caller.
- **Itself**: its own session, instructions, skills, harness and model. An agent with no harness
  set is routed on its task (the router hook), and the routing cost counts toward its week.

### Long work

The call is held by the proxy like any long call: past the harness's hold limit the model gets
`{ status: "pending", handle }` and calls `wait`. A second `delegate` call for the same agent and
the same task and context (whitespace aside) while the helper works **joins that helper**: it
starts no second run and answers with the same report. A different call is refused `busy`.

**When the caller's run ends with a helper still at work, the helper is stopped.** Its run ends
`cancelled` / `parent` (its own helper first, DEL-8), and what it had said and spent is written as
`delegation.finished` before the caller's report, after `notice delegation_stopped`. The work is not continued in the background and
not delivered as a later message: the next message to the caller resumes its conversation, and
the caller can ask again.

### What the owner sees

In the caller's run log, in the kernel's shapes (which `@polvo/shared` mirrors and the chat
renders):

1. `delegation.started { delegationId, toAgentId, childSessionId, childRunId, task }`.
2. `tool.progress` on the `delegate` call: "Vero started.", "Vero: <what its tool call does>",
   "Vero needs your OK." At most one every `progressEveryMs` (2 s).
3. A helper's approval, as `approval.requested` with the first detail
   `{ label: "Asked by", value: "Vero, helping Ori" }`, and its `approval.resolved`. The approval
   row belongs to the helper's run and shows in the root thread (`approvals.list({ threadId })`,
   the thread's `waiting` state); the owner answers it with `approvals.decide` as any other.
   Through several levels the card keeps the name of the helper that asked.
4. `delegation.finished { delegationId, state, summary, costMicrousd }`, always before the tool's
   own `tool.finished` and before the run's report.

The helper's transcript is its session: `childSessionId`, a session with `parentSessionId`,
`rootSessionId`, `depth` and a run with `origin: delegation`. When its run is over the session is
ended and lets go of the folder (`endedAt`, `checkoutPath: null`): it can be read, it takes no
message, and commit, discard and pull request on it are refused (`EngineError` `refused`,
`detail.reason = "helper_session"`, `HELPER_SESSION_REFUSAL`).

### Recovery

After a restart `recoverDelegations` (or `delegation.recoverSpace`) closes, in each interrupted
caller's log, the helper approvals still shown as open (`approval.resolved`, `cancelled`) and the
delegation (`notice delegation_interrupted`, then `delegation.finished`, `failed`, "The app
restarted while Vero was working on this."), and ends the helpers' sessions. The engine's own
recovery then ends both runs `failed` / `restart`. It must run first, since once the engine has
closed a log nothing can be added to it: `engine.openSpace` calls it through the extension's
`recoverSpace` hook. It is idempotent, so a host that still calls it before `openSpace` changes
nothing.

### Gaps in the extension point, and how each is worked around

| Missing                                                   | Here                                                                                      |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A host tool cannot see or reuse the handle of a held call | An identical call joins the same helper; its handle is another string for the same result |
| `RunScope` has no chain of agents                         | Read from the run rows, parent by parent                                                  |

### Tests

`test/delegation/`: `tool.test.ts` (schema, description, prompt, report, grants),
`delegation.test.ts` (two levels with cost roll-up, `tools/list`, grant intersection, own harness
and model, shared checkout), `refusals.test.ts` (every refusal, the joined duplicate call),
`lifecycle.test.ts` (a held call through `wait`, stop, a caller that does not wait, a failed
helper, the budget bound, approvals through three levels, the events the chat folds, a restart).

<!-- delegation:end -->

## Pull request proposals and the review queue

`src/proposals/` holds the proposals service, `orchestration.proposals` (`propose`, `update`,
`withdraw`, `decide`, `approveStack`, `openUnasked`, `list`, `forThread`, `diff`; `openUnasked`
is the host's approval where `unaskedAllowed` says the folder opens pull requests without asking
for this caller, of that proposal and of a lower one the same call made (`made`); an older lower
one still waiting for the owner stays theirs, and the new one waits on it), made by
`createProposalExtension` (`extension.ts`) with the denied-card listener and the `pullRequests`
port; the publish step (around `publishBranch` of `src/sessions/publish.ts`, which the plain
card uses too), stack rules, the watcher (`WATCH_INTERVAL_MS`, 60 s) and the agent tools (`git_status`, `propose_pull_request`,
`update_pull_request`, `withdraw_pull_request`, `list_pull_requests`). `src/queue/` is the read
model behind `GET /api/review`: sources for approvals, review items, children and proposals,
and `waitingCount`, the one number the badge and the pill share. Guide:
[docs/orchestration.md](../../docs/orchestration.md#pull-request-proposals).

## Orchestration

`src/orchestration/`. A lead chat starts children with `spawn`; each child is a thread of its own
with its own copy, it runs in the background class and reports back, and the lead hears the reports
when its thread is idle. The owner's guide is [docs/orchestration.md](../../docs/orchestration.md);
this section is the wiring.

```ts
await workspaces.assertGit(); // git 2.38+: merges use `git merge-tree --write-tree`
const orchestration = createOrchestration(engine, { reportBatchMs?, reportMaxChars? }); // 3000, 8000
engine.extend(orchestration.extension);
kernel.services.provide(OrchestrationService, orchestration);
```

The extension is `{ name: "orchestration", hostTools, recoverSpace, spaceOpened, planRun, guide,
orphanChatDeleting }`.
`Orchestration` adds `proposals` (the pull request proposals it registers as the `proposals`
extension), `children`, `child`, `stop` and `merge` (the owner's), `review` (`list`, `count`,
`decide`), `idle()` and `dispose()`. `decide` and `merge` are called only from the
owner's routes (`requireSpaceOwner`); no tool, hook or listener calls them.

| File | Holds |
| --- | --- |
| `index.ts` | `createOrchestration`, `OrchestrationService`, `planRun`, `guide` and `orphanChatDeleting` |
| `service.ts` | The shared context (`leadLocks`, `eventLocks`, the event listeners), child lookup, `leadOf`, `stopChild` |
| `tools.ts` | `spawn`, `children`, `message_child`, `stop_child` |
| `merge-tools.ts` | `merge_child`, `sync_child`, `run_checks` |
| `spawn.ts`, `merge.ts` | What `spawn` does; merges, pull requests, `mergeApproved`, `closeMerged`, the owner's merge |
| `limits.ts` | `mergeReasons(stat, limits)`: pure, in a fixed order |
| `review.ts` | The review service |
| `reports.ts` | Storing reports and notes, the batch timer, `flush` |
| `prompts.ts` | The task message and the nonce-fenced report message |
| `recovery.ts` | `recoverSpace`, `spaceOpened` |
| `refusals.ts` | The refusal codes and sentences |
| `views.ts`, `guide.ts` | Rows for the `children` tool and the API; the lead's guide |
| `work-status.ts` | `work_status`: the lead's host tool, the kernel tool (`workStatusHost(deps)`, for automations) and the pure `decideWorkStatus` behind both; counts from `readWorkCounts` in `@polvo/db`, goals through the injected `readNote` (`engine.memory.sharedNote`) |
| `work-goals.ts` | The Work loop's goals: `readWorkGoals`, the one rule that reads them out of `work-loop.md` (states `set`, `missing`, `empty`, `placeholder`, `unreadable`; at most 10, 300 characters each), and `readNoteGoals`, which fails closed. Shared by `work_status` and `GET /api/work-loop/goals` |

**Who gets the tools.** `leadOf(scope)`: depth 0, a thread that is an agent thread with no parent,
an agent with `can_lead`. Checked in `available` and again in every `call` (`not_lead`).

**Locks.** `flushLocks`, then `leadLocks` (per lead thread: every tool call that changes
something, every owner action on a child, every approved merge), then `eventLocks` (per child
thread: the listeners that move a child's state, taken before their first `await`). Code that
holds one never waits for one earlier in that list.

**The lease.** A tool call that changes the lead's copy passes `engine.runs.leaseOf(runId)` to the
`@polvo/workspaces` functions, so it can act during the lead's own run. It checks the call's abort
signal before every step that changes the copy; once the run starts ending the lease is revoked.

**State.** A child's state moves only through `setChildState(..., { from })`, so a change that no
longer applies does nothing. The listeners: `run.started` of the child thread (`queued`, and it
withdraws a live `child_merge` item), `onSlot` (`running`), approvals requested and resolved
(`waiting`, `running`), `threads.onIdle` (`reported`, `stopped` or `failed`, and the report).
`actions.onPublished` and denied or expired pull-request approvals move independent children.

**`planRun`** for a child thread that is not closed: `background` unless the message is the
owner's or a channel's, and the grants stored at spawn intersected with the agent's own.

**Reports** (`reports.ts`). `flush(space, leadThreadId)` under `flushLocks`: merge approved items;
return if the lead is archived, deleted, running or compacting; start a report message left in its
queue (matched by its idempotency key or its `child_note` card) and return; otherwise send every
undelivered report in one message with a `child_note` card and an idempotency key made from the
batch, then mark only rows whose `reported_at` is still the one read. Callers: the batch timer, the
lead's `onIdle`, `spaceOpened`.

**Child checks.** `run_checks` with a child passes `childCheckEnv(env)`: the lead run's environment
without the proxy variables, so the child's code gets no network and never the lead's egress
token. The result is kept only if the child did not move during the check.

**API.** `apps/api/src/modules/children/children.routes.ts` and `modules/review/review.routes.ts`; push notice `review.requested`; a
child thread's runs send no run notification.

### Test databases (`src/testdb/`)

`createTestDatabases({ adminUrl, liveUrl, redactor, log })`, wired by `createEngine` only when
`config.testPgUrl` (`POLVO_TEST_PG_URL`) is set. `start` refuses the live server (same host and
port, else the same `system_identifier`, else the same `pg_postmaster_start_time()`) and adds
`vector` and `pgcrypto` to `template1`. `createEngine`'s `start` runs it through
`startTestDatabases`: the live server still fails the engine's start, but a test server that does
not answer (in the workspace container it starts after the API) is logged and retried in the
background (`START_RETRY_MS`: 1, 2, 5, 10, 30, then every 60 s) while runs get
`notice test_db_unavailable` and no address. An env provider calls `prepare(slot)` for every run that
takes a slot: drop the databases role `polvo_t<slot>` owns, end its sessions, give it a fresh
password (registered with the redactor), make database `polvo_t<slot>`, revoke `CONNECT` from
`PUBLIC`. It returns `POLVO_TEST_DATABASE_URL`. A failure writes `notice test_db_unavailable` and
the run starts without it. A sweep revokes `CONNECT` from `PUBLIC` on databases the slot roles made
since. After a restart of the test server (its data is in memory) `template1` is prepared again.

### The check command (`src/checks/`)

`createChecks({ spaces, workspaces, redactor, log, isActive, timeoutMs?, audit?, launcher? })` →
`run(space, sessionId, { env, signal?, lease? })`. With `audit`, a result that ran (not `not_run`)
is recorded as the audit action `session.checks` (target: the session id; detail: result, sha,
dirty, detail), which the PR writeup reads for "Checks done". A `signal` already aborted, or
aborted while the copy is read, gives `not_run` ("Stopped before it started."): the check never
starts. `not_run` when the segment has no copy, is in
Scratch, the folder has no `check_command`, or the copy is busy and no lease was given. Otherwise
`/bin/sh -c <command>` in the copy as the harness user, with exactly `env`: one `exec` of the
launcher (default the bound one), labelled `check:<sessionId>`, with the copy as its one folder
and the network the env's proxy variables name (none for a run user without them). The launcher
holds the run user while it runs, so the space's sweep never stops it. The process group is
killed when the command ends, on the timeout (`POLVO_CHECK_TIMEOUT_MS`, default 20 minutes) or on
the signal (SIGTERM, then SIGKILL after 5 s), and the answer comes once nothing of it is left.
Answers `{ result, sha, dirty, detail, tail, durationMs }`; `tail` is the last 200 lines of
stdout and stderr together, redacted.

**Scratch children.** `spawn` with `folder: "none"`, or a lead with no folder, makes a child of
kind `scratch` (`children.kind`, migration 0010): `workspaceId` null, no copy, no branch. Its
succeeded run ends in state `done` (`stateAfter`), which is in `OPEN_STATES` but not counted by the
limit; `message_child` reopens it and refuses with `limit` at the limit. `merge_child`, `sync_child`,
`run_checks` and the owner's merge refuse with `no_folder` before any copy lookup. `closeChild`
removes the scratch folder (refused while a run holds it). Recovery fails a busy scratch child with
`RESTART_REPORT_SCRATCH` and archives an orphan scratch chat.

### Writeups (`src/sessions/writeup.ts`, `actions.ts`)

`createWriteups({ ask?, redactor })` → `{ writeup(space, sessionId, facts), plain(facts) }`. The
commit message, branch slug, PR title, summary, context and the commands run come from one
`runs.ask` with `fork: "prefer"` (a fork where the harness can fork, else the conversation itself)
and `guard: "folder-unchanged"` (Antigravity: an edit-permission ask whose folder is compared
before and after, its answer dropped and its changes put back when it changed anything), capped at
`WRITEUP_ASK_TIMEOUT_MS` (90 s), taken only when nothing holds the copy. `parseWriteup`
validates every field; any failure, a timeout or no answer gives the plain writeup from the changed
files. An `AskFolderLeft` gives the plain writeup with `folderLeft` (the harness's name) set: the
Keep (`commitRef`), the owner's pull request (`requestPr`) and the owner's proposal refuse that
attempt with `folderLeftRefusal` (`detail.reason: "folder_left"`), nothing committed or sent; the
next attempt asks again behind a fresh guard. An agent's proposal goes on: its commit is pinned
before the ask. Its summary ends with `FALLBACK_NO_ANSWER` when polvo got no answer, or `FALLBACK_UNUSABLE`
when the agent's answer could not be used. Text is redacted, then `defuse`d (mentions, closing-keyword
references, credit trailers, HTML, images; code left alone; `defuseCommitBody` also drops a trailing
trailer block). `composePrBody` lays out What and why, Checks done, Technical context and a footer.
The commit goes through `commit-tree -F -`. The remote name is `polvo/<slug>`, pushed create-only
(`push({ remoteBranch, createOnly })`), then `-2` to `-4` and the short sha when taken; a recorded
name is reused. `commit` with an explicit message, and a PR with an explicit title and body, make
no ask. The PR review checkout (`workdir.ts`) diffs against the pull request's own base
(`baseRef`); a name the check refuses falls back to the folder's base and `meta.json` gets
`baseNote`. The diff holds only the pull request's own commits: commits merged into its branch
that the base lacks, that hold none of the pull request's own commits, and that another branch in
the mirror holds (not the base, not one holding the pull request's own commits, not `agent/*`)
are merged onto the merge base in the mirror (`pinned-scope.ts` in
`@polvo/workspaces`, no ref made) and the diff starts there; `meta.json` lists them as `mergedIn`,
and says `scope: "all"` with a `scopeNote` when they conflict or number more than 8. Work merged
in from a branch no other branch holds (the author's own, a fork's) stays in the diff as the pull
request's change. A branch stacked by plain commits (no merge commit) still shows the other
branch's commits.

### Tests

`test/orchestration/` (spawn, reports, recovery, merges, review, limits, prompts, the guide, the
extension seams), `test/runs/slots.test.ts`, `test/checks/`, `test/testdb/` (skipped without a
reachable Postgres), and `apps/api/test/e2e/orchestration.test.ts` over the composed stack, with a
restart.

## Sandbox slots (`src/sandbox/`)

`Sandbox.exec` (contract G8) runs a fix's checks in a slot uid of `POLVO_UNTRUSTED_POOL`;
`slot.ts` has the folder layout and the reasons. Every command of a slot is one `exec` of the
engine's launcher (`SlotOps.exec`, `slotExec`): as the slot, or as the space's run user for the
git reads, its process group killed on the timeout, the batch's signal and its exit. The
extract, the copy's repository and the steps run under `SLOT_LIMITS`. The copy of the checkout and of its history are two `exec`s
joined by a stream (`git archive` into `tar`, `pack-objects` into `index-pack`); one side failing
stops the other. A step's command line comes from the `StepRuntime` (`runtime.ts`: the network
namespace launcher, `netns.ts`) without a privilege drop or limits; `runStep` starts it as the
slot, with the limits and leave to make a user namespace. Before and after each batch,
`killUidProcesses` (the launcher's `sweep`) stops every process of the slot uid.

## Harness installer (`src/harness-install/`)

`createHarnessInstaller({ recipes, managed, ... })` puts each recipe's pinned version at
`/opt/polvo-harness/<id>/<version>/` and swaps `<id>/current` to it atomically; installer.ts has
the full contract (modes, the check uid, retention). Recipe kinds, each a function from a pin
(plain data a plugin's `pin.ts` exports) to a `HarnessRecipe`:

| Kind | Checked by | Example |
| --- | --- | --- |
| `claudeRecipe(pin)` | signed release manifest (`gpgv`), then SHA-256 and size | Claude Code |
| `cursorRecipe(pin)` | SHA-256 pinned per architecture | Cursor CLI |
| `npmRecipe(pin)` | `npm ci --ignore-scripts` from the pin's committed `package.json` and `package-lock.json` (npm checks each tarball's `integrity`), then the installed version | ACP adapters (ACP design 6.1) |

```ts
interface NpmPin {
  id: string;        // recipe id and folder: "codex", "claude-acp"
  plugin?: string;   // owning plugin when not `id` ("claude")
  name: string; package: string; version: string;  // version exact
  entry: string;     // "dist/index.js", relative to the package
  sizeMb: number;
  omitOptional?: boolean;  // also --omit=optional (the lockfile's optional packages are skipped)
  manifest: string;  // package.json of a project with this one dependency
  lockfile: string;  // its package-lock.json
}
npmRecipe(pin, { registry?, npm? }): HarnessRecipe
installer.idsOf(plugin): string[]   // the recipe ids one plugin owns, in recipe order
```

- `npm ci --ignore-scripts --omit=dev [--omit=optional] --no-audit --no-fund --registry <registry>` runs in the
  staged version folder with an exact env: `PATH=/usr/local/bin:/usr/bin:/bin`, `HOME` and
  `npm_config_cache` in the stage's scratch folder. No install script runs; nothing of the host's
  npm config is read.
- Failures the owner reads: `EINTEGRITY` → integrity; a package at another version than the pin
  → integrity; registry unreachable → network; no space → the "disk is full" message; no `npm` →
  says so; anything else → npm's last line. The previous version stays current in every case.
- Layout: `<root>/<id>/<version>/node_modules/<package>/<entry>`; `bin` (and so `binPath`) is that
  entry. Folders 0755, files 0644 or 0755, as for every recipe.
- `HarnessRecipe.verify(dir)`, when present, replaces the `<bin> --version` run (an adapter has no
  documented `--version`); `npmRecipe` checks the installed `package.json` version and that the
  entry exists. `HarnessRecipe.plugin` (default `id`) lets one plugin own several recipes, such as
  Claude's CLI and its ACP adapter.
- Tests (`test/harness-install/npm.test.ts`) run a fake `npm` shell script: no network, no npm.

## Harness sign-in (`src/harness-login/`)

`createHarnessLogin({ recipes, loginAs, homeRoot, binPath, egress, spaceState?, launcher?, ... })`
runs a harness CLI's own sign-in command on the server, as the reserved sign-in uid, in a fresh
HOME of its own, through the egress proxy with the recipe's hosts only. session.ts has the walls
(one sign-in at a time, every end kills the uid's processes and empties the HOME, nothing the CLI
prints is logged). Every child goes through the launcher (default the bound one): the terminal is
a `spawn` labelled `sign-in:<id>`, as `runIdentity(loginAs)`, with the HOME as its one folder, the
proxy's port as its one endpoint, stdin open for the pasted code and stderr merged into the
output the reader sees; a cancel is the handle's `cancel`, then the uid's sweep (`stopUid`). The
file commands (`find -delete`, `test -f`, the copy) are `exec`s through the same launcher. Two
kinds of recipe share that machinery:

| Kind | The CLI | Done when | Then |
| --- | --- | --- | --- |
| token (`TokenLoginRecipe`, no `kind`) | prints a link, takes a pasted code, prints a token | the reader sees the token | `save(token)`: the API stores it as the plugin's secret (Claude `setup-token`) |
| file (`FileLoginRecipe`, `kind: "file"`) | prints a link, and a one-time code to type on the vendor's page or waits for a pasted code (`checkCode` present) | the recipe's `file` is in the sign-in HOME (polled every `pollMs`, as the sign-in uid) | the file moves to `<stateDir>/<store>`; `stored()` runs (the API's plugin check) |

What the owner sees (`LoginSession`): `state`, `url` (the link), `code` (file recipes: the
one-time code to type on the vendor's page, shown while waiting, never logged), `paste` (whether
`submit` takes a code; false for a device-code sign-in, where `submit` answers `not_waiting`).
`signedIn(id, spaceId)` says whether the space has a stored login (null for a token recipe).
`signOut(id, spaceId)` removes that stored file and nothing else (true when there was one, null for
a token recipe); a run linked to it then reports not signed in.

The login file (file.ts) is never read by polvo: the sign-in HOME is the sign-in uid's (0700), so
the check (`test -f`, not a link, not empty) and the copy run as that uid, the copy being `cat`
whose output the launcher streams into a file polvo opened (`wx`, 0600); the bytes pass through
polvo's memory on the way and nowhere else. Once the CLI has
exited (or 5 s after the file appeared), the copy is renamed into place:

```
<stateDir>/                polvo:<space gid> 2750   (ensureHarnessState)
  <plugin>/                polvo:<space gid> 2750   run users enter, never write
    login/ or signin/      polvo:<space gid> 2750
      <file>               <run uid>:<space gid> 0600
```

A space's runs share one run uid and group, so the file is that uid's: a run reads it through
its link and may rewrite it in place (Codex refreshes its token through the link), but no run can
replace it or a folder above it, and another space's run user cannot enter. In development (no
run user) it is polvo's own, 0600. A second sign-in replaces it with one `rename`.

`spaceState(spaceId) → { dir, runAs }` is the API's: the space's `EnginePaths.harnessState` and
its run user (`SpaceRuntime.runAs`). Without it a file sign-in is refused (`unavailable`).
`start(id, owner, save, stored?)`: `save` is only called for a token recipe.

Tests: `test/harness-login/session.test.ts` (token, a fake CLI speaking a line protocol) and
`test/harness-login/file.test.ts` (file, a fake CLI that prints a link and code, or takes a
pasted one, and writes a login file).
