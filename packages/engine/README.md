# @polvo/engine

Runs, sessions, the event log, the MCP tool proxy, approvals, and the safety layer they stand
on. It provides the kernel's service keys at boot (`Runs`, `Tools`, `Approvals`, `Sessions`,
`Budget`, `Intake`, `Audit`, `Redact`). Architecture sections 4 to 8 are the spec.

Imports `@polvo/kernel`, `@polvo/db`, `@polvo/workspaces` and node builtins. No fastify, no
plugin, no `@polvo/shared`.

## Layout

Each area is a folder under `src/` with its own `index.ts`. `src/index.ts` re-exports each
folder with one line. A new area adds a folder and a line; it never exports from inside another
area's folder. Tests live in `test/<area>/`.

| Folder           | Step            | What                                               |
| ---------------- | --------------- | -------------------------------------------------- |
| `src/secrets/`   | `engine-safety` | Credential storage, envelope encryption, slots     |
| `src/redact/`    | `engine-safety` | The redactor, streaming redaction, log sinks       |
| `src/budget/`    | `engine-safety` | Caps, the cost estimator, the run meter, `Budget`  |
| `src/egress/`    | `engine-safety` | The CONNECT-only egress proxy and its policy       |
| everything else  | `engine-core`   | Runs, sessions, event log, tool proxy, approvals … |
| `src/delegation` | `delegation`    | The `delegate` host tool                           |

Tests that need Postgres read only `TEST_DATABASE_URL` and skip (saying so) without it:

```sh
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
row does not decrypt. Ported from dex's `credentials/crypto.ts`.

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
  (6 for `.env` values). Each literal is also matched URL-encoded and JSON-escaped.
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
  by Postgres so DST is right. Automation days start at 00:00 likewise.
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
  MTok). Every conversion rounds up. `snapshot().estimated` is the label to carry to `usage`
  events, `runs.cost_estimated` and the report.
- **Run meter**: own + tool + delegated; fires `onCap` once with `BUDGET_END`, `onWarn` once at
  80 %. Cost never goes down within a run.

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
egressAllowFromEnv(env)                               // POLVO_EGRESS_ALLOW, comma or space separated
```

Per CONNECT: a live run token in `Proxy-Authorization` (Basic `polvo:<token>` or Bearer), else 407;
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
nftables rule of `deploy/homelab` that drops the harness users' traffic except to loopback ports
4421 and 4422. On a Mac with `POLVO_ISOLATION=none` there is no such rule and no separate user: a
harness that ignores `HTTPS_PROXY`, or a `curl --noproxy '*'` inside it, reaches the network
directly. Starting the proxy there only exercises the code path; it is not a boundary.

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
  `createCostEstimator({ models, model, estimateFactor })`, `seed` the prompt, instructions and
  skills; on every `HarnessEvent`: `estimator.observe`, then `meter.setOwn(snapshot.costMicrousd,
snapshot.estimated)`; on `onCap` stop the harness and end with `BUDGET_END`. Pass
  `RunLimits.maxCostMicrousd = plan.capMicrousd` for harnesses with `hardBudget`.
- Run start and end: `redactor.refreshDotenv(checkoutPath)`.
- Tool pipeline: step 2 `credentials.checkGrant`, step 4 `budget.check`, step 5
  `budget.needsCallApproval`, `ToolCallContext.secrets = credentials.toolSecrets(space, pluginId, grants.credentials)`,
  step 7 `redactor.redactJson` on the output, step 8 `meter.addTool` and `addRunToolCost`.
- Egress: at run start `egress.grant(token, egressPolicy({ runId, network: workspace.network, modelHosts: harness.modelHosts, extraAllow: egressAllowFromEnv(env) }))`
  and `buildHarnessEnv({ proxyUrl: egress.proxyUrl(token) })` unless isolation is `none`; at run
  end `revoke(token)`. The same 64-hex token as the MCP proxy is fine.
- Session actions that push: `credentials.withGitAuth(space, workspace.pushCredentialId, (auth) => workspaces.push(c, { remoteUrl, auth }))`.
