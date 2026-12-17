# Polvo v0.5.6 "Trust the agents" — Design

- **Epic:** `polvera-org/polvo-bot#762`
- **Base branch:** `v0.5.5` (audited at `fee9f54ea`; builds on and replaces `#761` / PR `#765`'s `.env` surface with in-app Machines)
- **Status:** Blueprint for ticket decomposition and parallel implementation (no product code; all owner decisions locked on 2026-12-17)
- **Context scope:** `polvera-org/polvo-bot` only; multi-user (`v0.6.0`) is deferred and noted only at revisit seams

## Goal and Non-Goals

**Goal:** Turn Polvo from a permission-gated system into an empowering, bounded one. Every normal run works without asking and has the agent's computer. Interactive approval gates and legacy opt-in switches are deleted, repository merge/branch rules move to the repository host's rulesets, owner judgment moves to a structured multiple-choice **Decision tool** (non-blocking wherever reversible, logged for scorecard agreement rate), and remote work moves to generic **Machines** managed in the app (replacing `POLVO_EGRESS_TRUSTED_HOSTS` from `#761` / PR `#765`) with host-side SSH credentials and per-agent egress scoping.

**Non-goals:**
- Designing multi-user permissions (`v0.6.0`). Today every space is the owner's; revisit seams are flagged explicitly in Section 5.
- Weakening silent walls (Sandcrab sandbox, host-side secrets, space uid/firewall wall, spend/process caps, egress log, untrusted PR review isolation, or `#765`'s per-run egress address rules).

---

## 1. Three Structural Pieces: Shapes Compared & Decisions

### 1.1 One Run Kind

**Today:** Every run traverses three stacked gates: `decideRunAutonomy` (`packages/engine/src/runs/autonomy.ts`), `createRunEnvGuard` (concurrent autonomous-vs-credential refusal matrix in the same file), and `decideComputer` (`packages/engine/src/runs/computer.ts`). Runs fork into standard (no shell writes without approval cards, uncommitted changes, hidden `git`/`gh`) vs autonomous vs computer, gated by `POLVO_AUTONOMY`, `POLVO_COMPUTER`, `agents.autonomy`, and plugin `Approvals`.

#### Shape A (Chosen): Two profiles (`work` vs `untrusted` + auxiliary `summary`/`compact`) with one flat `decideRunCapabilities` check separating wall readiness from origin-scoped credentials
- Every `work` run works without asking and has the agent's computer (shell, real `git` and `gh`, persistent tool homes, test DB, open 443 + assigned Machines' exact `host:port` targets when `originTrusted`, commit adoption at run end). There is no "standard" or "asking" run mode.
- The only non-`work` runs are silent isolation/utility profiles that never prompt:
  1. `profile: "untrusted"` (GitHub PR review / unvetted external diffs: pinned checkout, file tools only, no shell, no network, no memory, no app tools, no broker, no machines, throwaway HOME).
  2. `purpose: "summary" | "compact"` (auxiliary host-driven compaction/hand-over: read-only, no computer, no broker, no machines).
- Host wall readiness is verified once at boot (merging `ISOLATION_CHECK_IDS` + `COMPUTER_CHECK_IDS` into one isolation self-test in `packages/engine/src/isolation/self-test.ts`). On a container/production host (`POLVO_ISOLATION=sandcrab` or `users`), a failed wall self-test **refuses** runs (fail-closed) rather than downgrading to an asking mode that no longer exists. In local development (`POLVO_ISOLATION=none`, explicitly opted in outside containers), runs still execute without asking with container-only walls omitted and `Settings > Security` displaying `isolation: none`.
- **Origin trust (`decideOriginTrust`)** stays as a silent, zero-prompt boundary for **space-level credentials and assigned Machines only** (git broker, assigned machines + their per-run egress targets, proxied API keys), never for prompting:
  - `owner` (in-app chat) → full grants.
  - `automation` → full grants only for owner-authored schedule routines (`isOwnerRoutineRun`); external/plugin-triggered routines (e.g. webhook/GitHub payloads reading untrusted text, `#120`) run prompt-free in their sandbox with **no git broker, no machines (and no private egress targets), and no proxied keys**.
  - `channel` (Slack, Telegram, etc.) → full grants only when the verified platform sender id is on the plugin's owner-only `trustedSenders` allowlist (`senderOnAllowlist`); unlisted channel senders run prompt-free in their sandbox with **no git broker, no machines (and no private egress targets), and no proxied keys**.
  - `delegation` (child, helper, report wake-up) → inherits `originTrusted` from its parent run, persisted on `runs.origin_trusted` so engine restarts no longer strip a child's grants (directly resolves `#537`).
- `createRunEnvGuard` loses its autonomous-vs-credential downgrade/refusal matrix and simplifies to `SpaceUserSweeper` (`enter`/`release`/`hold`/`sweepIdle` until `#596` drops `users` isolation).

#### Shape B (Rejected): Single universal capability with zero origin distinction
- Every non-`untrusted` run receives the git broker, assigned machines, and proxied keys regardless of origin.
- **Why rejected:** Interactive approval friction and outer caller authentication are different concerns. Giving an unlisted Slack user in a shared channel or an external webhook-triggered routine SSH access to the owner's Tailscale machines and `gh pr merge` turns a single external prompt injection into full compromise of repos and remote boxes, while saving zero clicks for the owner (who is already on `trustedSenders` and owns their scheduled routines). Shape A eliminates 100% of approval friction while keeping the outer trust edge intact.

#### Harnesses & Git Rulesets (Decided)
- **Harnesses that cannot work without asking (`@polvo/plugin-cursor`):** Cursor CLI has `autonomy: false`, deliberately omits `--force`/`--yolo`, puts `CURSOR_API_KEY` raw in the run env (no model proxy), lacks `untrusted`, `usage`, `cost`, and `contextUsage`, and relies on static `cli-config.json` allowlists that break computer-style shell usage. **Retired and removed in v0.5.6** (owner decision, 2026-12-17): delete `packages/plugins/cursor/`; existing Cursor agents remain readable and show `blocked` readiness prompting the owner to pick a supported harness (Claude Code, Codex, Antigravity, pi, or crabagent).
- **Codex & Antigravity own-login exception:** Both harnesses refresh space sign-in files in `stateDir` (`ownLoginAutonomy: true`) because they lack a model-proxy route. With no per-agent consent switch, this stays an accepted, documented boundary under Sandcrab (one plain note on the Codex/Antigravity plugin settings page and in `docs/security.md`). Developer-home logins outside `POLVO_DATA_DIR` remain refused in container installs.
- **Git / `gh` restrictions moved to repository host rulesets:**
  - **Delete from Polvo:** `space_settings.protect_production`, `POLVO_PROTECTED_BRANCHES`, `BUILTIN_PROTECTED`, `packages/engine/src/computer/push-policy.ts`, `/broker/push-check`, `ChildGrant` (`POLVO_PR_*` env vars), `gh pr merge` refusal, REST/GraphQL merge refusals, protected-branch write refusals, tag push refusals, non-`polvo/` branch deletion refusals, `gh release` / `gh workflow` / `gh run rerun|cancel|delete` / `gh cache` / `gh project` / `gh gist` refusals, and `deploy/agent/hooks/pre-push` (deleted once the secret-filename check moves into the host broker). Repository host rulesets and the bot's fine-grained token scopes decide what a bot can push, tag, or merge.
  - **Keep in Polvo (secret & host-execution wall, never prompts):** GitHub token stays host-side (`POST /broker/git-credential` → 403; `gh auth token`/`--show-token`/`ssh-key`/`gpg-key` refused), `/git/github.com/<owner>/<repo>` stays scoped to the run's granted repositories, host `gh` runs in an empty temp dir (never checkout `.git`), host file-path arguments refused (`--body-file /path`, `-F @path`, `--recover`), `gh extension` / `gh stack` refused (no arbitrary binaries on host next to the token), `--hostname` locked to `github.com`, `gh secret`/`variable` and `/secrets`/`/variables` endpoints refused, and `ADMIN` endpoints (`deleteRepository`, branch protection & ruleset edits, collaborators/hooks) refused so a misconfigured classic PAT cannot delete the rulesets that bound it. Move the accidental secret-filename check (`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `id_dsa*`, `.netrc`, `_netrc`) into the host broker's `git-receive-pack` inspection (`#569`, enforced even with `--no-verify`) and delete `deploy/agent/hooks/pre-push`.
- **Stacked child merges:** Local `merge_child` merges a child branch into its lead's feature branch — completely git-reversible and never pushed to a protected branch. Delete `mergeReasons`, `mergeMaxLines`, `mergeMaxFiles`, and `child_merge` review items. Keep `maxChildren` (resource cap). Leads use `raise_decision` when a merge involves a real judgment call.

---

### 1.2 Decision Tool & Decision Log

**Today:** Tool approvals (`packages/engine/src/approvals/`) are binary (`approve`/`deny`), always blocking, always expire (15 min default), cancel when a run ends, and record no agent recommendation. Change proposals (`apps/api/src/change-proposals/`) handle structured config mutations with target-hash drift checks. GitHub review-loop questions (`QueueEntry.question`) are GitHub-specific.

#### Shape A (Chosen): Dedicated `decisions` domain (`decisions` table + `apps/api/src/decisions/` service, `QueueSource`, and `EngineExtension`) mirroring `change-proposals/`
- **Structure:** Space-scoped `decisions` table in `@polvo/db`, wire schemas in `packages/shared/src/decisions.ts`, service + `QueueSource` (`kind: "decision"`) + `EngineExtension` (`raise_decision`, `list_decisions`, `withdraw_decision`) in `apps/api/src/decisions/`, routes in `apps/api/src/modules/decisions/decisions.routes.ts`. Zero new `@polvo/engine` package edges (`scripts/package-edges.mjs` and `ENGINE_AREAS` remain untouched).
- **Illegal states made unrepresentable:**
  - `options`: 2 to 4 choices (`id`, `label`, optional `summary`), unique ids.
  - `recommended`: required, validated to match one `options[i].id`.
  - `mode`: `"proceed" | "wait"` (discriminated). `"proceed"` (reversible) returns immediately with `{ id, status: "open", mode: "proceed", proceedWith: recommended }` so the agent keeps working without waiting. `"wait"` (irreversible) requires a non-empty `irreversibleReason` and holds the tool call through Polvo's existing `Holds` (`packages/engine/src/tools/hold.ts` → `pending` + `mcp__polvo__wait`).
- **Owner response & wake-up semantics:**
  - Atomic CAS (`open` → `answered`), computing `agreed = (chosenOptionId === recommendedOptionId)` on write.
  - For `mode: "proceed"`: if `agreed === true` and `note` is empty, **no wake-up** (zero chatter, zero extra run cost — the agent already did what the owner confirmed). If `agreed === false` or `note` is non-empty, wake the source chat via `engine.threads.send(..., idempotencyKey: "decision:answer:<id>")` (mirroring `apps/api/src/change-proposals/service.ts:wake`) so the agent adjusts/reverts.
  - For `mode: "wait"`: if the calling run is still live, wake its in-memory waiter so `raise_decision`/`wait` returns `{ status: "answered", chosen, agreed, note }` directly. Unlike old approvals, a `"wait"` decision **never cancels when a run ends or the server restarts** — it remains `open` in the queue, and answering it after the run ended wakes the source chat via `engine.threads.send` with the same idempotency key.
- **Automation compatibility:** Existing `core.wait_approval` automation nodes route transparently to a 2-option `"wait"` decision (`continue` / `stop`, recommended `continue`) and wake on `"decision.answered"`, allowing the entire `approvals` subsystem to be deleted cleanly.
- **Scorecard & evals feed:** `decisions` stores `agent_id`, `recommended_option_id`, `chosen_option_id`, `agreed`, `mode`, `decided_at`. `apps/api/src/scorecard/` reads window totals per agent (`answered`, `agreed`, `overridden`, `agreementRate`, `blockingCount`, `nonBlockingCount`) for `AgentScorecardDto` — giving every agent (coding or non-coding) a live calibration metric. Emits kernel event `"decision.answered"` for future eval rubrics (`packages/kernel/src/points/evals.ts`).

#### Shape B (Rejected): Extend `approvals` or `change_proposals` with a `"decision"` subtype
- **Why rejected:** `approvals` is built around binary approve/deny, short TTL expiry, run-end cancellation, and `consumeApproval` bindings; keeping it alive to host decisions defeats deleting the approval machinery. `change_proposals` is built around `baseHash`/`currentHash` drift detection, `beforeSnapshot` diffs, and host-side `apply()` handlers, whereas decisions are agent-executed judgment calls over 2–4 options with agreement tracking. A small dedicated `decisions` table and module (matching `change-proposals/`'s exact footprint) keeps both domains minimal and pure.

---

### 1.3 Machines (Generic Remote Workload Hosts — Replaces `#761` `.env` List)

**Today:** Runs are trapped inside the Sandcrab sandbox's CPU/RAM/OS. `scripts/checks-remote.mjs` only works from an owner's laptop with local SSH keys. `#761` (PR `#765`, `v0.5.5`) shipped an interim `.env` list (`POLVO_EGRESS_TRUSTED_HOSTS`) opening listed `host:port` targets to every working run across all agents and spaces, backed by reusable per-run egress proxy enforcement (`EgressPolicy.trusted`, `parseTrustedHost`, `isListableAddress`, `canonicalIp`, `trustedEntry`, `coversAddress`).

**Owner decision (2026-12-17):** In v0.5.6, **Machines replaces `POLVO_EGRESS_TRUSTED_HOSTS` completely**. Adding a machine in the app (space owner only, audited) and assigning it to agents is what makes that machine's exact `host:port` reachable through the egress proxy — with zero `.env` edit and zero server restart — and only for trusted working runs of its assigned agents. Once Machines and its UI ship, the `.env` mechanism is **removed** (not retired behind a flag).

#### Shape A (Chosen): In-app Machines driving per-run `EgressPolicy.trusted` + host-executed SSH via MCP `HostTool`s (`list_machines`, `machine_exec`, `machine_copy`) with host-side `ssh_key` credentials
- **Data ownership:** Space-scoped `machines` table + `agent_machines` join table in `@polvo/db` (mirroring `agent_credentials` in `packages/db/src/repos/agents.ts`). Private SSH keys live encrypted in the existing `credentials` table (`type: "ssh_key"`, already in Postgres & SQLite `CHECK` constraints and `packages/engine/src/secrets/values.ts`, with line-by-line redaction in `secretStrings`).
- **Dynamic per-agent egress opening (reuses `#765` proxy engine, zero `.env` / zero restart):**
  - `apps/api/src/machines/` registers an `EngineExtension.egressTargets(scope)` provider (same pattern as `envProviders` / `guidesOf`). When `buildRequest` creates a run's egress grant on `127.0.0.1:4422`, it populates `EgressPolicy.trusted` **exclusively** with the `{ host, port }` entries of the machines assigned to `scope.agentId` — and **only** when `profile === "work"`, `purpose === "chat"`, and `originTrusted === true` (never for `untrusted` runs, short asks, summaries/compactions, sandbox steps, harness sign-ins, unlisted channel senders, or external-trigger automations).
  - **All `#765` safety rules stay intact:** exact `host` and `port` match (no wildcards), loopback and link-local refused both on machine save (`parseTrustedHost`) and in the proxy, a private-network address (RFC 1918, Tailscale CGNAT `100.64.0.0/10`, unique-local IPv6 `fc00::/7`) reached **only** when the CONNECT target is that exact **IP literal** (`coversAddress`; a DNS name reaches its public unicast answers only), and DNS resolved once to prevent rebinding.
  - **Tighter scope than `#765`:** Unassigned agents cannot reach another agent's machines at the TCP proxy level, and adding/assigning a machine takes effect on the agent's very next run without restarting Polvo.
  - `POST /api/machines/:id/test` issues a short-lived, single-target egress grant (`trusted: [{ host, port }]`, `network: "off"`) for the probe and revokes it in `finally`, so testing a machine passes through the exact same proxy rules.
- **Host-side execution (mirrors `gh-host.ts` and `workspaces/src/remote.ts`):**
  - `apps/api/src/machines/` runs `/usr/bin/ssh` (already installed via `openssh-client` in `deploy/workspace/Dockerfile`) on the host via `currentLauncher().exec({ as: HOST })` inside `credentials.withSecret(space, machine.credentialId, ...)`.
  - Private key and pinned `known_hosts` are written `0600` inside a `0700` host `mkdtemp` folder removed in `finally`. The private key **never enters** the Sandcrab sandbox, the run's env, HOME, logs, or tool outputs.
  - **Single egress enforcement point:** Host `ssh` connects via `-o ProxyCommand="node /opt/polvo/agent/libexec/egress-connect.mjs <tokenFile> %h %p"` pointing at `127.0.0.1:4422` using the run's egress token (passed via a `0600` file in the host temp dir, never argv). Consequently:
    1. Every machine connection enforces `#765`'s exact `host:port`, IP-literal private-address rule, DNS rebinding protection, and loopback/link-local refusal.
    2. Every machine connection automatically appears in `run_egress` (the run's Network tab and `Settings > Security`).
    3. Cancelling or ending the run revokes its egress token and tears down every open SSH tunnel immediately.
  - `machine_exec` runs inside `Holds` (`pending` + `mcp__polvo__wait`), so long builds, checks, GPU jobs, or macOS builds never time out MCP clients.
  - `machine_copy` streams single files (including `.tar.gz` or `git bundle` archives) up to 50 MB between a symlink-confined path inside the run's folders (`open-run-file.ts` pattern) and the remote machine over the same egress-proxied host SSH wrapper.
- **Generic & agent-legible:** `runContext` injects a compact `machinesBlock` (mirroring `proxiedKeysBlock` in `packages/engine/src/runs/instructions.ts:304`, so mid-chat assignments appear on the next turn without busting the cached system prompt) listing each assigned machine's slug, name, description, tags, and default workdir. Works identically for a Linux checks box, a Mac Studio, a GPU node, or a media host, across every harness.

#### Reused from `#765` vs Removed in v0.5.6

| Surface from PR `#765` | Disposition | Exact Files & Symbols |
|---|---|---|
| Per-run egress proxy trusted-target check & address rules | **Reuse** (fed from assigned Machines) | `packages/engine/src/egress/address.ts` (`isListableAddress`, `canonicalIp`), `packages/engine/src/egress/policy.ts` (`TrustedHost`, `TrustedHostParse`, `EgressPolicy.trusted`, `parseTrustedHost`, `trustedEntry`, `coversAddress`), `packages/engine/src/egress/proxy.ts` (`trustedEntry` + `coversAddress` + `dial`), `packages/engine/src/egress/index.ts`, `packages/engine/test/egress/{proxy,trusted}.test.ts`, `packages/engine/test/sandbox/sandbox.test.ts` |
| `.env` parser, config plumbing & redactor entry | **Delete** | `apps/api/src/config/network.ts` (`egressTrustedFrom`, `TRUSTED_HOST_WHY`), `apps/api/src/config.ts` (`ApiConfig.egressTrusted`), `apps/api/src/config/engine.ts` (`egressTrusted`), `packages/engine/src/core/context.ts` (`EngineConfig.egressTrusted`), `packages/engine/src/runs/request.ts` (`config.egressTrusted`), `packages/engine/src/redact/sources.ts` |
| Read-only API route, shared DTO & Settings › Security list | **Delete** | `apps/api/src/modules/work/work.routes.ts` (`GET /api/space/trusted-hosts`), `apps/api/test/fixtures/route-table.txt`, `packages/shared/src/settings.ts` (`trustedHostsSchema`, `TrustedHostsDto`), `apps/web/src/api/settings.ts` (`TrustedHost`, `getTrustedHosts`, `useTrustedHosts`), `apps/web/src/mock/domains/settings.ts`, `apps/web/src/routes/settings/SecuritySettings.tsx` (`TrustedHostsView`, `trustedTarget`) |
| Run-notes `.env` text & shell `SSH_PROXY_COMMAND` | **Delete** (replaced by `machinesBlock` + host `egress-connect.mjs`) | `packages/engine/src/runs/instructions.ts` (`trustedHosts`, `trustedHostsLine`, `hostPortOf`, `SSH_PROXY_COMMAND`) |
| Obsolete `.env` / route / notes tests & docs | **Delete / update** | Delete `apps/api/test/trusted-hosts.test.ts`, `packages/engine/test/runs/trusted-hosts-notes.test.ts`, `packages/engine/test/egress/ssh-proxy-command.test.ts`; clean `apps/api/test/{config,config-engine}.test.ts`, `apps/web/test/work.test.tsx`, `packages/engine/test/runs/egress-token.test.ts`; update `apps/api/README.md`, `packages/engine/README.md`, `deploy/workspace/env.example`, `docs/security.md` |

**Startup behavior when the removed env var is still set in `polvo.env`:** **Warn and ignore (do not refuse boot).** Why: (1) ignoring it fails closed — zero private hosts are opened by the removed variable; (2) refusing boot on `polvo upgrade` would lock the operator out of the web app when they need the UI running to add those hosts in `Settings > Machines`; (3) it matches the other retired v0.5.6 env vars (`POLVO_COMPUTER`, `POLVO_AUTONOMY`, `POLVO_PROTECTED_BRANCHES`, `POLVO_PERMISSION_TOOL`). In `apps/api/src/config.ts`, a generic retired-env warning check (or single upgrade-notice check matching the removed variable name) logs the migration hint and ignores the value. To satisfy a clean dead-code audit, `t11b` verifies zero remaining code references to the variable outside `changes/`, upgrade notes, and the one startup warning entry (if kept by name) — or, even cleaner, `loadConfig` warns on any unknown `POLVO_*` environment variable not in the known config set, pointing to the v0.5.6 upgrade notes so **zero** literal references to the removed variable remain anywhere in source code or tests! **Chosen:** emit a startup warning for any unrecognized `POLVO_*` key in `apps/api/src/config.ts` (excluding `POLVO_*_BIN` and standard known keys), so an operator who leaves a removed variable in `polvo.env` gets a clear startup warning while `git grep` for the removed variable name returns **nothing** anywhere outside `changes/` and upgrade notes.

#### Shape B (Rejected): Sandbox-side `ssh` with keys in the sandbox or a filtered host `ssh-agent` signing socket mounted into Sandcrab
- **Why rejected:**
  1. Putting private keys in the sandbox violates the non-negotiable secret wall (a tricked run can exfiltrate the SSH private key over HTTPS 443).
  2. Mounting a custom filtering `ssh-agent` socket into Sandcrab requires new Sandcrab socket-relay plumbing, a wire-level SSH-agent parser to bind `SSH2_AGENTC_SIGN_REQUEST` blobs to a specific host/key (preventing cross-host key misuse), and loses structured per-command auditing and host-enforced `known_hosts`/`ForwardAgent=no`.
  3. Non-developer agents would have to assemble brittle `ssh -o ProxyCommand=...` shell lines in bash, whereas `machine_exec` + `machine_copy` are self-describing, cross-harness, and require zero `polvo.nft` or Sandcrab changes. (A thin `polvo-machine` CLI shim over `/broker/machine`, like `deploy/agent/bin/gh`, can be added later without changing Shape A's backend.)

---

## 2. Frozen Contracts & Boundaries

Parallel builders code against these exact contracts. File ownership is frozen in `docs/plans/trust-the-agents.flow.yaml`.

### 2.1 Capability Decision (`packages/engine/src/runs/capabilities.ts`)

Replaces `packages/engine/src/runs/autonomy.ts` (`decideAutonomy`, `decideRunAutonomy`) and `packages/engine/src/runs/computer.ts` (`decideComputer`).

```ts
export type RunProfile = "work" | "untrusted";

export type OriginTrustInput =
  | { kind: "owner"; spaceOwner: boolean }
  | { kind: "delegation"; parentOriginTrusted: boolean }
  | { kind: "automation"; ownerScheduleRoutine: boolean }
  | { kind: "channel"; senderTrusted: boolean };

export interface RunCapabilitiesInput {
  isolation: "sandcrab" | "users" | "none";
  isolationSelfTestOk: boolean;       // merged ISOLATION + COMPUTER check lines
  profile: RunProfile;
  purpose: "chat" | "summary" | "compact";
  harnessSupportsPromptFree: boolean; // false only if a legacy/custom plugin cannot
  modelProxyGranted: boolean;
  ownLoginHarness: boolean;           // Codex / Antigravity / unrouted crabagent
  runAs: RunAs | null;
  engineUid: number | null;
  foldersUnderDataDir: boolean;
  hasProcessLimits: boolean;
  egressAvailable: boolean;
  origin: OriginTrustInput;
}

export type RunCapabilitiesDecision =
  | {
      ok: true;
      /** True on every `work` run (never on `untrusted`, `summary`, or `compact`). */
      promptFree: boolean;
      /** True when container box (shims, git/gh broker path, persistent tool homes, test DB, commit adopt) is active. */
      box: boolean;
      /** Open public 443 (`false` only for `untrusted`). Assigned Machines' exact `host:port` targets are attached to `EgressPolicy.trusted` only when `originTrusted` is true. */
      network: boolean;
      /** Silent origin trust: grants git broker, assigned Machines (and their per-run egress targets), and proxied API keys. */
      originTrusted: boolean;
      /** True when running on Codex/Antigravity space sign-in instead of model proxy. */
      ownLogin: boolean;
    }
  | { ok: false; reason: string };
```

**Invariants of `decideRunCapabilities`:**
1. `profile === "untrusted"` → `{ ok: true, promptFree: false, box: false, network: false, originTrusted: false, ownLogin: false }` (untrusted review/fix runs stay file-tools-only, zero shell/network/credentials/machines).
2. `purpose === "summary" || purpose === "compact"` → `{ ok: true, promptFree: true, box: false, network: false, originTrusted: false, ownLogin: false }` (read-only auxiliary ask).
3. On container isolation (`sandcrab` or `users`), `decideRunCapabilities` returns `{ ok: false, reason }` (refusing the run rather than downgrading) if any wall fails: `!isolationSelfTestOk`, `!runAs || runAs.uid === 0 || runAs.uid === engineUid`, `!foldersUnderDataDir`, `!hasProcessLimits`, `!egressAvailable`, `!harnessSupportsPromptFree`, or `(!modelProxyGranted && !ownLoginHarness)`.
4. `originTrusted` is true iff:
   - `owner`: `spaceOwner === true` (always true while multi-user is deferred; checked so v0.6.0 has one seam),
   - `delegation`: `parentOriginTrusted === true` (read from persisted `runs.origin_trusted` on the parent run),
   - `automation`: `ownerScheduleRoutine === true` (`isOwnerRoutineRun`),
   - `channel`: `senderTrusted === true` (`senderOnAllowlist`).
5. On `isolation === "none"` (explicit local dev only, never in container): `{ ok: true, promptFree: true, box: false, network: true, originTrusted: originTrust(origin), ownLogin: !modelProxyGranted }`.
6. Broker, Machines, and Proxied Keys check `caps.originTrusted && caps.profile === "work"`: if false, none of them are issued/offered.
7. Run end commit handling: `caps.box ? "adopt" : "fold"` (every container `work` run adopts commits; untrusted/dev folds).

**Existing patterns to mirror:**
- `packages/engine/src/runs/computer.ts:isOwnerRoutineRun`, `senderOnAllowlist` (keep exact pure functions, move into `capabilities.ts`).
- `packages/engine/src/isolation/self-test.ts:ISOLATION_CHECK_IDS`, `COMPUTER_CHECK_IDS` (merge into one unified boot check list; remove `computerOn` flag from `IsolationReport`).

---

### 2.2 Decision Tool, Stored Record & Review Queue Entry

**Wire schemas (`packages/shared/src/decisions.ts`):**

```ts
export const DECISION_MODES = ["proceed", "wait"] as const;
export const DECISION_STATES = ["open", "answered", "withdrawn", "dismissed"] as const;
export const DECISION_OPTION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export const decisionOptionSchema = z.strictObject({
  id: z.string().regex(DECISION_OPTION_ID_RE),
  label: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(300).optional(),
});

export const raiseDecisionInput = z
  .strictObject({
    title: z.string().trim().min(1).max(120),
    question: z.string().trim().min(1).max(2000),
    options: z.array(decisionOptionSchema).min(2).max(4),
    recommended: z.string().regex(DECISION_OPTION_ID_RE),
    rationale: z.string().trim().min(1).max(500),
    mode: z.enum(DECISION_MODES).default("proceed"),
    /** Required when mode === "wait". Plain sentence explaining why this step cannot be undone. */
    irreversibleReason: z.string().trim().min(1).max(300).optional(),
  })
  .refine((v) => new Set(v.options.map((o) => o.id)).size === v.options.length, {
    message: "Option ids must be unique.",
  })
  .refine((v) => v.options.some((o) => o.id === v.recommended), {
    message: "recommended must match one of the option ids.",
  })
  .refine((v) => v.mode !== "wait" || !!v.irreversibleReason, {
    message: 'mode "wait" requires irreversibleReason explaining why this cannot be undone.',
  });

export const decisionAnswerInput = z.strictObject({
  choice: z.string().regex(DECISION_OPTION_ID_RE),
  note: z.string().trim().max(2000).optional(),
});
```

**Stored record (`decisions` table — PG `0054_decisions.sql` / SQLite `0030_decisions.sql`):**
- `id` UUID PK
- `space_thread_id` UUID NULL (FK `threads(id)` ON DELETE SET NULL) — source chat to link & wake
- `run_id` UUID NULL (FK `runs(id)` ON DELETE SET NULL)
- `automation_run_id` UUID NULL, `node_id` TEXT NULL (for `core.wait_decision` / compat `core.wait_approval`)
- `agent_id` UUID NULL (FK `agents(id)` ON DELETE SET NULL)
- `mode` TEXT NOT NULL `CHECK (mode IN ('proceed', 'wait'))`
- `state` TEXT NOT NULL DEFAULT `'open'` `CHECK (state IN ('open', 'answered', 'withdrawn', 'dismissed'))`
- `title` TEXT NOT NULL
- `question` TEXT NOT NULL
- `options_json` JSONB/TEXT NOT NULL (array of `{ id, label, summary? }`)
- `recommended_option_id` TEXT NOT NULL
- `rationale` TEXT NOT NULL
- `irreversible_reason` TEXT NULL
- `chosen_option_id` TEXT NULL
- `agreed` BOOLEAN NULL (`chosen_option_id = recommended_option_id` set atomically on answer; NULL until answered)
- `decision_note` TEXT NULL
- `decided_by` TEXT NULL
- `created_at` TIMESTAMP NOT NULL, `decided_at` TIMESTAMP NULL
- Indexes: `(state, created_at)` for queue & `countAwaitingOwner`; `(agent_id, decided_at)` for scorecard window queries.
- Cap: `DECISION_MAX_OPEN = 50` per space (same anti-spam pattern as `CHANGE_PROPOSAL_MAX_OPEN`).

**MCP HostTools (`apps/api/src/decisions/tools.ts`, registered via `engine.extend(...)`):**
- `raise_decision`: unavailable in `untrusted` or `summary`/`compact` runs.
  - `mode === "proceed"` → inserts `open` row, emits `"decision.created"`, returns immediately: `{ id, status: "open", mode: "proceed", proceedWith: input.recommended }`.
  - `mode === "wait"` → inserts `open` row, emits `"decision.created"`, awaits in-memory waiter (inside `Holds`, so MCP clients get `{ status: "pending", handle }` past `holdMs` and poll with `wait`). On owner answer while live, returns `{ id, status: "answered", chosen, agreed, note }`. On run abort/end, returns error to the ending run while leaving the DB row `open`!
- `list_decisions`: lists open/recent decisions (default `states: ["open"]`, limit 20).
- `withdraw_decision`: lets the raising agent withdraw its own still-`open` decision (`open` → `withdrawn`).

**Review Queue Entry (`packages/shared/src/review.ts` & `packages/engine/src/queue/types.ts`):**
- `QUEUE_KINDS`: `["decision", "merge", "change", "pr_tick", "github"]` (`"approval"` deleted; `"decision"` added).
- `QueueEntry` adds optional `decision` block:
  ```ts
  decision?: {
    mode: "proceed" | "wait";
    options: { id: string; label: string; summary?: string }[];
    recommended: string;
    rationale: string;
    irreversibleReason: string | null;
  };
  ```
- `blocking`: `row.mode === "wait"` (lists blocking decisions first in the queue via existing `compareEntries`).
- `actions`: `["answer", "dismiss", "open"]`.
- `POST /api/decisions/:id/answer` (`requireSpaceOwner`): validates `choice` is in `row.options`, runs atomic CAS `open -> answered`, sets `agreed`, emits `"decision.answered"`, wakes live run waiter OR (if `mode === "proceed"` and `!agreed || note`, OR `mode === "wait"` and run is no longer live) wakes source chat via `engine.threads.send(..., idempotencyKey: "decision:answer:<id>")`.
- `POST /api/decisions/:id/dismiss` (`requireSpaceOwner`): `open -> dismissed` (excluded from agreement rate denominator).

**Scorecard & Evals addition (`packages/shared/src/scorecard.ts`, `apps/api/src/scorecard/`):**
- Add to `agentScorecardSchema`:
  ```ts
  decisions: z.object({
    answered: count,
    agreed: count,
    overridden: count,
    agreementRate: z.number().min(0).max(1).nullable(), // null when answered === 0
    blocking: count,
    nonBlocking: count,
  }),
  ```
- Query: `SELECT mode, agreed FROM decisions WHERE agent_id = $1 AND state = 'answered' AND decided_at >= $2 AND decided_at < $3`.
- Emit kernel event `"decision.answered"` with `{ spaceId, decisionId, agentId, agreed, mode }` for later eval consumers.

**Existing patterns to mirror:**
- `apps/api/src/change-proposals/{service,queue,tools}.ts` (`KeyedMutex`, CAS state transitions, `wake` via `engine.threads.send`, `EngineExtension`, `QueueSource`).
- `packages/engine/src/tools/hold.ts` (`Holds` for `"wait"` mode).
- `apps/web/src/routes/review/actions.tsx:GithubAnswer` (option selection + optional note UX, upgraded to one-tap option buttons with recommended badge).

---

### 2.3 Machines Record, Assignment, Credentials & Execution

**Stored records (PG `0055_machines.sql` / SQLite `0031_machines.sql`):**
- `machines` table:
  - `id` UUID PK
  - `slug` TEXT NOT NULL UNIQUE (`^[a-z0-9][a-z0-9-]{0,62}$`)
  - `name` TEXT NOT NULL (1..80 chars)
  - `description` TEXT NOT NULL DEFAULT `''` (up to 1000 chars — hardware, OS, installed tools, purpose)
  - `host` TEXT NOT NULL (validated via `@polvo/engine` `parseTrustedHost(`${host}:${port}`)` — exact IP literal for LAN/Tailscale private hosts, or public DNS name; wildcards, numeric-label tricks, loopback & link-local refused at save AND at runtime)
  - `port` INTEGER NOT NULL DEFAULT 22 `CHECK (port >= 1 AND port <= 65535)`
  - `username` TEXT NOT NULL (`^[a-z_][a-z0-9._-]{0,63}$`, no leading `-`)
  - `credential_id` UUID NULL FK `credentials(id)` ON DELETE SET NULL (must reference a credential of `type = 'ssh_key'`)
  - `known_hosts` TEXT NULL (pinned OpenSSH `known_hosts` line(s); required before `machine_exec`/`machine_copy` will connect)
  - `default_workdir` TEXT NULL (max 500 chars; no NUL/newlines)
  - `tags_json` JSONB/TEXT NOT NULL DEFAULT `'[]'` (up to 10 short tags)
  - `created_at`, `updated_at`
- `agent_machines` join table:
  - `agent_id` UUID NOT NULL FK `agents(id)` ON DELETE CASCADE
  - `machine_id` UUID NOT NULL FK `machines(id)` ON DELETE CASCADE
  - PRIMARY KEY `(agent_id, machine_id)`
- Also in `0055` / `0031`: `ALTER TABLE runs ADD COLUMN origin_trusted BOOLEAN NOT NULL DEFAULT false` (fixes `#537`).

**Credentials & host-side holding:**
- Reuse `credentials` table with `type: "ssh_key"` (already in `packages/db` `CHECK` constraint and `packages/engine/src/secrets/values.ts:secretOf` + `secretStrings` redaction).
- Expose `"ssh_key"` in `packages/shared/src/credentials.ts` (`CREDENTIAL_TYPES`) and `apps/api/src/modules/settings/settings.routes.ts`.
- Add `POST /api/machines/keygen` (`requireSpaceOwner`): generates an Ed25519 keypair on the host (`ssh-keygen -t ed25519 -N "" -C "polvo:<slug>"`), stores the private key directly via `credentials.create(space, { type: "ssh_key", ... })`, deletes temp files in `finally`, and returns `{ credentialId, publicKey }` (the private key is never returned).
- Add `POST /api/machines/:id/test` (`requireSpaceOwner`): grants a short-lived single-target egress token (`trusted: [{ host, port }]`, `network: "off"`) on the egress proxy (revoked in `finally`), probes connectivity through `127.0.0.1:4422` (which enforces `#765` rules and returns a clear hint to use the IP literal if a DNS name resolves privately), fetches the remote host key via `ssh-keyscan` if `known_hosts` is unset (returning the SHA-256 fingerprint + `knownHostsLine` for the owner to confirm and save via `PATCH /api/machines/:id`), or runs `true` over SSH if `known_hosts` is already saved.

**API routes (`apps/api/src/modules/machines/machines.routes.ts`, all mutations `requireSpaceOwner`, audited):**
- `GET /api/machines` (includes `assignedAgentIds: string[]`, `ready: boolean`, and `notReadyReason: string | null`, never secrets)
- `POST /api/machines`, `PATCH /api/machines/:id` (both validate `host:port` through `parseTrustedHost`, rejecting loopback, link-local, wildcards, and numeric labels immediately), `DELETE /api/machines/:id`
- `POST /api/machines/keygen`
- `POST /api/machines/:id/test`
- Agent assignment: `machineIds: z.array(z.uuid()).max(50)` on `agentInputSchema` / `agentPatchSchema` / `agentSchema` (`packages/shared/src/agents.ts`), owner-only write with audit `agent.machines` (mirroring `canReadDiagnostics` in `apps/api/src/modules/agents/agents.routes.ts:78-84`).

**Engine extension seam (`packages/engine/src/extension/index.ts`):**
- Add optional `egressTargets?(scope: Pick<RunScope, "space" | "agentId" | "originTrusted" | "untrusted">): Promise<TrustedHost[]>` on `EngineExtension`. `buildRequest` collects targets only when `profile === "work" && purpose === "chat" && originTrusted` and passes them as `trusted` to `egressPolicy(...)`.

**MCP HostTools (`apps/api/src/machines/tools.ts`, registered via `engine.extend(...)`):**
- Offered only when `scope.originTrusted === true && !scope.untrusted` AND the agent has `>= 1` assigned machine.
- `list_machines`: returns assigned machines (`slug`, `name`, `description`, `host`, `port`, `username`, `defaultWorkdir`, `tags`, `ready`, `notReadyReason` — e.g. missing SSH key or unpinned `known_hosts`).
- `machine_exec`:
  ```ts
  z.strictObject({
    machine: z.string().regex(MACHINE_SLUG_RE),
    command: z.string().min(1).max(32_000),
    workdir: z.string().min(1).max(500).optional(), // overrides defaultWorkdir
    env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), z.string().max(4000)).optional(),
    stdin: z.string().max(256 * 1024).optional(),
    timeoutSec: z.number().int().min(1).max(1800).default(300),
  })
  ```
  Returns `{ exitCode, stdout, stderr, truncated, durationMs }` (redacted, stdout capped at 32 KB, stderr at 16 KB).
- `machine_copy`:
  ```ts
  z.strictObject({
    machine: z.string().regex(MACHINE_SLUG_RE),
    direction: z.enum(["to", "from"]),
    localPath: z.string().min(1).max(1000),  // confined to run's workdir/extraDirs/agentDir, O_NOFOLLOW
    remotePath: z.string().min(1).max(1000), // no NUL/newlines
    timeoutSec: z.number().int().min(1).max(600).default(120),
  })
  ```
  Max 50 MB per copy.

**Host SSH execution contract (`apps/api/src/machines/ssh.ts` + `deploy/agent/libexec/egress-connect.mjs`):**
1. Verify `machine` is in the run's assigned machines, `machine.credentialId` is set, and `machine.knownHosts` is non-empty.
2. Acquire per-run concurrency slot (max 4 concurrent machine calls per run) and per-machine slot (max 8).
3. Inside `credentials.withSecret(space, machine.credentialId, ...)`:
   - `mkdtemp` (`0700`), write `id` (`0600`), `known_hosts` (`0600`), and `egress-token` (`0600`, holding the run's egress proxy URL/token when egress proxy is active).
   - Spawn `/usr/bin/ssh` via `currentLauncher().exec({ as: HOST, signal: ctx.signal, timeoutMs })` with:
     `-F /dev/null -T -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=<kh> -o ForwardAgent=no -o ClearAllForwardings=yes -o PermitLocalCommand=no -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=3`
     plus `-o ProxyCommand="node /opt/polvo/agent/libexec/egress-connect.mjs <tokenFile> %h %p"` (when egress proxy is running), `-p <port> -i <id> -- <username>@<host> <remoteCmd>`.
   - `workdir` and `env` are safely shell-quoted on the host before prepending `cd <quoted> && env ... -- sh -c <quotedCommand>` (never unquoted interpolation).
   - Remove host temp dir in `finally`.
4. Record audit row `machine.exec` / `machine.copy` once per `(runId, machineId)`.
5. `runContext` (`packages/engine/src/runs/instructions.ts`) appends a compact `machinesBlock` when assigned machines exist (mirroring `proxiedKeysBlock`).

**Existing patterns to mirror:**
- `packages/workspaces/src/remote.ts:170-227` (temp `0600` key + `known_hosts` + strict SSH options + `finally` cleanup).
- `packages/engine/src/computer/gh-host.ts` (host execution via `currentLauncher().exec({ as: HOST })` in throwaway dir).
- `apps/api/src/attachments/open-run-file.ts` (symlink-safe local path confinement for `machine_copy`).
- `apps/api/src/diagnostics/index.ts` (`EngineExtension` registration in `compose.ts`).

---

## 3. Deletion List (Every Gate from the Inventory)

Every entry in `.polvo/memory/_shared/context/polvera/trust-the-agents-inventory.md` accounted for:

| # | Inventory Gate / Switch | Action | Exact File Paths | Notes |
|---|---|---|---|---|
| 1 | Harness autonomy (`POLVO_AUTONOMY`, `agents.autonomy`, `decideAutonomy`) | **Delete** switches; **Keep** silent wall checks in `capabilities.ts` | `packages/engine/src/runs/autonomy.ts`, `apps/api/src/config/engine.ts`, `apps/api/src/agent-autonomy.ts`, `apps/api/src/modules/agents/agents.routes.ts`, `packages/shared/src/agents.ts`, `apps/web/src/routes/agents/editor/AdvancedSection.tsx` | Broken container wall refuses run instead of downgrading. |
| 2 | Space run environment claim (`createRunEnvGuard`) | **Delete** downgrade/refusal matrix; **Keep** uid/sandbox sweeper | `packages/engine/src/runs/autonomy.ts` → replace with `packages/engine/src/runs/sweeper.ts`, `packages/engine/src/runs/request.ts` | Sweeper stays until `#596` removes `users` isolation. |
| 3 | Computer grant (`POLVO_COMPUTER`, `decideComputer`, `COMPUTER_HIDDEN_TOOLS`) | **Delete** | `packages/engine/src/runs/computer.ts`, `packages/engine/src/computer/tools.ts`, `apps/api/src/config/engine.ts`, `apps/api/src/ops/isolation.ts`, `apps/web/src/routes/settings/SecuritySettings.tsx`, `packages/plugins/github/src/tools.ts` | Every `work` run has the computer; delete redundant `github_{list_prs,comment,label}` tools. |
| 4 | Computer origin (`ComputerOrigin`, `ComputerRuns`) | **Keep** (narrowed to credentials/machines & persisted) | `packages/engine/src/runs/computer.ts` → `capabilities.ts`, `packages/engine/src/runs/start.ts`, `runs.origin_trusted` | Never prompts; gates git broker, machines, and proxied keys only. Persisted to fix `#537`. |
| 5 | Harness tool permissions (`permission` tool, `RunPermissions.ask`, plugin `Approvals`, `POLVO_PERMISSION_TOOL`, `ApprovalCard`) | **Delete** | `packages/engine/src/tools/permission.ts`, `packages/engine/src/approvals/service.ts`, `packages/engine/src/queue/approvals.ts`, `packages/acp/src/settings.ts`, `packages/acp/src/bridge.ts` (ask branch), `packages/plugins/{claude,codex,antigravity,pi,crabagent}`, `apps/api/src/modules/runs/runs.routes.ts` (`/api/approvals/*`), `apps/web/src/components/ApprovalCard.tsx` | Keep silent read-only/`untrusted`/`runDir` hard guards in ACP bridge & pi gate. |
| 6 | Always allow (`permission_rules`) | **Delete** | `packages/engine/src/tools/rules.ts`, `packages/db/src/repos/permission-rules.ts`, `apps/api/src/purge.ts` (legacy rule import), `permission_rules` table | No permission cards → no allow rules. |
| 7 | Generic tool confirmations (`tools/steps/approval.ts`, `outward` `confirm()`, `core.wait_approval`) | **Delete** tool gate; **Move to prompt**; **Replace** automation node | `packages/engine/src/tools/steps/approval.ts`, `packages/kernel/src/points/tool.ts`, `packages/plugins/slack/src/tool.ts`, `packages/automations/src/nodes/actions.ts` | Hard spend caps stay; `core.wait_approval` maps to `core.wait_decision` for saved graphs. |
| 8 | Prompt/skill/routine/hire changes (`change_proposals`) | **Keep** | `apps/api/src/change-proposals/handlers/{agent-prompt,skill,automation,automation-words,agent-hire}.ts` | Non-blocking owner governance with diffs & rollback; revisit under `#139`. |
| 9 | Host chat push/open PR approval card | **Delete** approval step | `packages/engine/src/sessions/actions/pull-requests.ts`, `apps/api/src/modules/sessions/sessions.routes.ts` | Owner click in UI executes directly; keep tip/branch integrity checks and audit row. |
| 10 | Folder unasked PR (`openPrsUnasked`) | **Delete** | `apps/api/src/modules/settings/settings.routes.ts`, `apps/web/src/routes/settings/WorkspacesSettings.tsx`, `apps/web/src/mock/domains/chat.ts`, `packages/shared/src/workspaces.ts`, `packages/db/src/repos/workspaces.ts` | Dead in real API; retired by direct push and computer runs. |
| 11 | Full PR proposal service (docs-only) | **Delete** prose | `docs/security.md` | Remove obsolete sections. |
| 12 | Production protection (`protectProduction`, `POLVO_PROTECTED_BRANCHES`, `BUILTIN_PROTECTED`) | **Delete**; **Move to host rulesets + prompt** | `packages/engine/src/computer/{broker,push-policy,gh-policy}.ts`, `packages/shared/src/settings.ts`, `packages/db/src/repos/settings.ts`, `apps/api/src/modules/settings/settings.routes.ts`, `apps/web/src/routes/settings/SecuritySettings.tsx` | GitHub branch rulesets enforce protected branches and merges. |
| 13 | Broker ref safety (tags, deletes, `ChildGrant` PR locks) | **Delete** ref policy; **Keep** repo scoping | `packages/engine/src/computer/{push-policy,broker,gh-policy}.ts`, `packages/engine/src/runs/request.ts` (`runPrEnv`) | Keep `/git/github.com/<owner>/<repo>` repo-scope wall; delete `/broker/push-check` and `POLVO_PR_*`. |
| 14 | Local git hook (`pre-push`) | **Delete** hook; **Move** secret-filename check to host broker receive-pack (`#569`) | `deploy/agent/hooks/pre-push` (delete), `packages/engine/src/computer/receive-pack-check.ts` (new), `packages/engine/src/computer/broker.ts` | Enforced on host even with `--no-verify`; `.github/workflows/` governed by GitHub token scope. |
| 15 | Broker `gh` command perimeter | **Keep** secret/host-exec/`ADMIN` wall; **Delete** merge/release/workflow/project/gist refusals | `packages/engine/src/computer/{gh-policy,gh-host,broker}.ts`, `deploy/agent/bin/gh` | Agents can merge, release, rerun CI; token, host files, extensions, `SECRETS` & `ADMIN` ruleset-edit endpoints stay closed. |
| 16 | Stacked child merge review gate (`mergeReasons`, `mergeMaxLines`, `mergeMaxFiles`) | **Delete**; **Keep** `maxChildren` | `packages/engine/src/orchestration/{merge,merge-tools,limits}.ts`, `packages/shared/src/settings.ts`, `packages/db/src/repos/settings.ts`, `apps/web/src/routes/settings/` | Local branch merge is reversible; leads merge directly or call `raise_decision`. |
| 17 | Run prompts (standard-run fork, "never merge", approval instructions) | **Move to prompt** (rewrite) | `packages/engine/src/runs/instructions.ts`, `packages/engine/instructions/system.md`, `AGENTS.md`, `packages/bundles/content/skills/work-loop/{SKILL.md,references/standing-orders.md}`, `packages/bundles/content/agents/*` | Single prompt voice: "this is yours; these few are never; raise a decision when...". |
| 18 | Egress proxy, `run_egress` log, `POLVO_EGRESS_TRUSTED_HOSTS` & `workspaces.network` | **Keep** proxy & `#765` per-run address/target rules; **Delete** `POLVO_EGRESS_TRUSTED_HOSTS` `.env` surface & `workspaces.network` | Keep `packages/engine/src/egress/{policy,proxy,address}.ts`; delete `POLVO_EGRESS_TRUSTED_HOSTS` across `apps/api/src/config{,/network,/engine}.ts`, `apps/api/src/modules/work/work.routes.ts`, `packages/engine/src/{core/context,redact/sources,runs/instructions,runs/request}.ts`, `packages/shared/src/settings.ts`, `apps/web/src/{api/settings,mock/domains/settings,routes/settings/SecuritySettings}.ts(x)`; delete `workspaces.network` in `packages/shared/src/workspaces.ts`, `packages/db/src/repos/workspaces.ts`, `apps/api/src/modules/settings/settings.routes.ts`, `apps/web/src/routes/settings/WorkspacesSettings.tsx` | One network rule: public 443 + assigned Machines' exact `host:port` on `originTrusted` work runs; `untrusted` always off. |
| 19 | Host isolation (Sandcrab, `polvo.nft`, boot self-test) | **Keep** (unified self-test) | `apps/api/src/config/isolation.ts`, `apps/api/src/sandcrab.ts`, `packages/engine/src/isolation/self-test.ts`, `deploy/workspace/polvo.nft` | Merge `ISOLATION_CHECK_IDS` + `COMPUTER_CHECK_IDS`; no `computerOn` split. |
| 20 | Credential grants (model proxy, credential proxy, git/gh broker) | **Keep** (extended by Machines SSH) | `packages/engine/src/egress/{model-proxy,credential-grants}.ts`, `packages/engine/src/computer/broker.ts`, `packages/engine/src/runs/credential-proxy.ts` | Secrets stay host-side; Codex/Antigravity own-login documented in threat model. |
| 21 | Spend & process ceilings (`prlimit`, budget caps, `POLVO_MIN_FREE_GB`, `POLVO_MAX_RUNS`) | **Keep** | `packages/engine/src/budget/{caps,service}.ts`, `packages/engine/src/runs/limits.ts`, `apps/api/src/config/engine.ts` | Delete per-call approval prompt branch; keep hard run/week/month/daily caps. |
| 22 | Cursor harness (`@polvo/plugin-cursor`) | **Delete** (retire) | `packages/plugins/cursor/`, `apps/api/src/plugins/registry.ts` | Removed in v0.5.6; existing Cursor agents show `blocked` readiness until switched. |

---

## 4. The New Threat Model (Half-Page)

**Core premise:** Every `work` run has a real shell, open HTTPS (443), git/gh, and any assigned Machines, with zero interactive permission prompts. Security therefore relies on **silent containment walls and external host rules**, never on hoping the owner notices a malicious bash command on an approval card.

**What a tricked (prompt-injected) `work` run CAN reach:**
- Every file inside its own checkout, extra folders, agent memory, space `_shared/` memory, and agent home folder.
- Public internet over HTTPS 443 and (for `originTrusted` runs only) the exact `host:port` of Machines explicitly assigned to that agent, plus whatever actions those Machines' remote SSH user can run.
- Any repository action that the bot's GitHub token and the repository's GitHub rulesets allow (opening PRs, pushing branches/tags, merging PRs on unprotected branches or once required checks/approvals pass).
- Proxied API keys granted to that agent (within their per-run request/spend/route caps) and, if the space uses Codex or Antigravity, that space's Codex/Antigravity sign-in files.
- Outward plugin tools granted to that agent (e.g., `slack_post`), bounded by the agent's explicit grants and prompt guardrails.

**What BOUNDS it (all silent, never prompt):**
1. **Sandbox & space wall:** Sandcrab sandbox + per-space Linux uid + `polvo.nft` allowlist. The run cannot read Polvo's env, database, `CREDENTIALS_MASTER_KEY`, API port (`4420`), host loopback/link-local services, or any other space's files or processes.
2. **Host-side secrets:** GitHub tokens, proxied API keys, model API keys (Claude/pi/crabagent), and Machine SSH private keys never enter the sandbox. A tricked run can *use* a granted capability during the run, but cannot *exfiltrate* the underlying secret for later use outside Polvo. Host receive-pack inspection refuses commits that add secret-looking files (`.env`, `*.pem`, `*.key`, `id_*`, `.netrc`) even with `--no-verify`.
3. **Origin, per-agent machine scoping & untrusted isolation:** Unvetted GitHub PR reviews run in `profile: "untrusted"` (no shell, no network, no memory, no tools, no credentials, no machines, no private egress targets). Unlisted channel senders and external-trigger automations receive **no** git broker, **no** machines or private egress targets, and **no** proxied keys. Even trusted working runs only get egress access to the exact `host:port` of Machines assigned to that agent (IP literals only for private/tailnet addresses; loopback and link-local never).
4. **Repository host rulesets & token scopes:** Protected branches, required human approvals, required CI checks, merge queue policy, and workflow-file writes are enforced by GitHub itself — outside Polvo's blast radius (with `gh-policy.ts` still refusing `ADMIN` ruleset/repo-delete endpoints and repo `SECRETS` as defense-in-depth).
5. **Resource caps & full auditability:** Hard per-run/weekly/monthly spend caps, `prlimit` process/memory limits, `POLVO_MAX_RUNS`, `POLVO_MIN_FREE_GB`, per-machine concurrency/timeout caps, and append-only audit + `run_egress` logs for every outbound connection, credential lend, and machine execution.

---

## 5. Migration Note & Multi-User (`v0.6.0`) Revisit Seams

### Existing Installs & Operator Upgrade Checklist
1. **Before upgrading to v0.5.6 (operator action — prominent in release notes):** Verify GitHub repository rulesets on every default and release branch (`main`, `v*.*.*`): require pull requests, status checks, and human approval where bots must not self-merge, and verify the bot's GitHub token lacks `Administration: write` (and `workflows: write` unless intended). Once upgraded, Polvo no longer blocks `gh pr merge` or pushes to `main`.
2. **Environment variables (`polvo.env`):** `POLVO_COMPUTER`, `POLVO_AUTONOMY`, `POLVO_PROTECTED_BRANCHES`, `POLVO_PERMISSION_TOOL`, and `POLVO_EGRESS_TRUSTED_HOSTS` are removed. Existing installs that still have any removed `POLVO_*` variable set **do not fail boot** — `loadConfig` warns on unrecognized `POLVO_*` variables and ignores them (failing closed: zero hosts opened). Installs that set `POLVO_EGRESS_TRUSTED_HOSTS` in `v0.5.5` add those hosts in **Settings › Machines**, assign them to the agents that need them, and delete the line from `polvo.env` (no restart required after adding a machine).
3. **Database migrations (Postgres `packages/db/drizzle/tenant/` + SQLite `packages/db/migrations/sqlite/space/`):**
   - `0054` / `0030` (additive): create `decisions` table + indexes.
   - `0055` / `0031` (additive): create `machines` and `agent_machines` tables; add `runs.origin_trusted` (`DEFAULT false`).
   - `0056` / `0032` (cleanup, after code stops reading old objects): close any open `child_merge` `review_items` (`state = 'done'`); drop `permission_rules` and `approvals` tables; drop columns `agents.autonomy`, `workspaces.open_prs_unasked`, `workspaces.network`, `space_settings.protect_production`, `space_settings.chat_approval_minutes`, `space_settings.merge_max_lines`, `space_settings.merge_max_files`. (On SQLite, check index/constraint dependencies before `DROP COLUMN`, using standard table-rebuild where needed.)
4. **Saved settings & automations:**
   - Stale `approvals` keys in `plugin_settings` JSON are ignored on read and dropped on next save.
   - Saved automation graphs containing `core.wait_approval` nodes continue working by routing to `core.wait_decision` (`Continue` / `Stop`, recommended `Continue`).
   - Existing agents pinned to `cursor` remain visible in the roster with `blocked` readiness prompting the owner to select another harness.

### Re-Triage of Later Milestones
- **Close / moot:** `#230` (local `POLVO_BASE_BRANCH` guard), `#537` (fixed directly by `runs.origin_trusted`), `#569` (secret-filename receive-pack check implemented directly in `t3b`; workflow part delegated to GitHub token scopes), `#455` (moot with Cursor retired in `t4`), `#548` & `#380` (moot except for any narrow surviving read-only guard).
- **Re-scope:** `#639` (`v0.5.9` Security hardening → audit Sandcrab walls, host SSH/gh isolation, secret proxies, spend caps), `#571` (host `gh` live test → add merge under rulesets), `#368`/`#397`/`#59` (test on single unified run path), `#546` (apply bidi/zero-width check to `decisions` too), `#120` (confirm `originTrusted = false` on external-trigger automations), `#497`/`#490`/`#596`/`#600` (`v0.5.10`), `#139`/`#175`/`#617`/`#242`/`#262`/`#263` (`v0.5.11` copy & governance alignment).

### Multi-User (`v0.6.0`) Revisit Seams (Do Not Build Now)
1. **`decideOriginTrust` (`owner` case):** Today every signed-in app user owns the space. In `v0.6.0`, non-owner members must not automatically inherit space-owner git broker, assigned machines (or their egress targets), or proxied keys.
2. **Host-network reachability across multi-tenant spaces:** Because Machines are already space-scoped and per-agent, Space A's agents never receive Space B's machines; however, in a multi-tenant host where Space A and Space B belong to *different* owners, `v0.6.0` must ensure one space's owner cannot add an arbitrary LAN/tailnet IP belonging to another tenant or host infrastructure (e.g. an optional host-level CIDR ceiling if multi-tenant hosting is ever offered).
3. **Decision answering & machine management:** Already gated by `requireSpaceOwner`; `v0.6.0` must decide whether members may answer decisions raised inside their own chats.
4. **Space-shared `agentDir` & Codex/Antigravity `stateDir`:** Acceptable while one owner owns the space; revisit if untrusted members share one space.

---

## 6. Verification Surface (For Vero)

1. **Unified run path (unit + live Sandcrab):** Every `work` run launches prompt-free with computer, adopts commits, pushes, and merges a PR on a test repo; a protected branch ruleset on the test repo rejects direct push/merge with GitHub's own error; host broker receive-pack refuses a push adding `.env` or `id_ed25519` even with `--no-verify`. Broken boot isolation self-test refuses runs rather than downgrading.
2. **Origin trust boundary:** Untrusted PR review has zero shell/network/broker/machines/keys/private-egress targets. Unlisted channel sender and external-trigger automation run prompt-free with zero broker/machines/keys/private-egress targets. Child run survives an engine restart and retains `origin_trusted` (`#537`).
3. **Decisions round-trip:** Non-blocking (`mode: "proceed"`) returns immediately with `proceedWith`, logs agreement with zero wake-up when confirmed without note, and wakes the chat once (idempotent) when overridden or noted. Blocking (`mode: "wait"`) holds via `Holds`/`wait`, survives run end / server restart, and wakes the chat if answered after run end. Scorecard displays accurate `agreementRate` per agent.
4. **Machines security & live check (no `.env` edit, no restart):** Owner adds a Tailscale IP-literal machine in `Settings > Machines`, generates a host key, tests & pins host key, and assigns it to an agent; on the agent's next run (without restarting Polvo), `machine_exec` and `machine_copy` succeed and appear in `run_egress`; an unassigned agent cannot reach that machine through the tool or egress proxy; private DNS names, loopback, and link-local are rejected at save and in the proxy; SSH private key is absent from sandbox filesystem, env, logs, and outputs; cancelling the run kills the host SSH process and closes its tunnel.
5. **Removal & upgrade checks:** Migrations `0054`–`0056` (PG) and `0030`–`0032` (SQLite) run cleanly on an existing DB; unrecognized/removed `POLVO_*` env vars log a startup warning and are ignored; `git grep POLVO_EGRESS_TRUSTED_HOSTS` returns nothing outside `changes/` and upgrade notes; `pnpm web:screenshot` verifies Review queue decision cards, Settings › Machines, Settings › Security (no Trusted hosts list), Settings › Folders (no `network`/`openPrsUnasked`), Agent Editor, and Agent Scorecard in light/dark at desktop and mobile widths.

---

## 7. Decisions (owner, 2026-12-17)

All design questions were decided by the owner on 2026-12-17; no open questions remain.

1. **Cursor harness (`@polvo/plugin-cursor`):** Retire and remove in v0.5.6. Existing Cursor agents remain readable with `blocked` readiness prompting the owner to switch harnesses; closes `#455` as moot.
2. **Repository-admin perimeter in `gh-policy.ts`:** Keep `ADMIN` (repo deletion, branch protection/ruleset edits, collaborators/hooks) and `SECRETS` refused in `gh-policy.ts` as defense-in-depth against a misconfigured classic PAT deleting the rulesets Polvo relies on.
3. **Accidental secret-filename push guard:** Keep the `.env`/`*.pem`/`*.key`/`id_*`/`.netrc` check and move it into the host broker's `git-receive-pack` inspection (closing `#569` even under `--no-verify`), then delete `deploy/agent/hooks/pre-push` completely.
4. **Change proposals (`change_proposals`):** Keep unchanged in v0.5.6 as non-blocking owner governance over prompts, skills, automations, and hires; revisit under `#139`.
5. **Per-folder `workspaces.network` switch:** Delete `workspaces.network` across schema, API, engine, and web so network policy lives in one place (public 443 + assigned Machines on trusted runs; `untrusted` always off).
6. **Machines replaces `POLVO_EGRESS_TRUSTED_HOSTS` (`#761` / PR `#765`):** Adding and assigning a machine in the app (space owner only, audited) dynamically opens its exact `host:port` in `EgressPolicy.trusted` for trusted working runs of its assigned agents (no `.env` edit, no restart, keeping all `#765` address/literal/origin safety rules). Once Machines and its UI land, the entire `POLVO_EGRESS_TRUSTED_HOSTS` `.env` surface is removed cleanly with zero dead code left behind.
