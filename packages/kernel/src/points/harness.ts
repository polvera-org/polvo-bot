// Harness contract v2 (architecture section 4), plus context reporting for threads (direction
// section 2). A harness plugin implements `Harness` and registers it in `enable`.
import { z } from "zod";

import type { RunProfile } from "../services.js";

export const HARNESS_CONTRACT_VERSION = 2;

export const RUN_STATES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "capped",
  "timed_out",
] as const;
export const TERMINAL_RUN_STATES = [
  "succeeded",
  "failed",
  "cancelled",
  "capped",
  "timed_out",
] as const;
export const END_REASONS = [
  "user",
  "timeout",
  "idle",
  "cap",
  "turns",
  "budget",
  "restart",
  "shutdown",
  "parent",
  "error",
] as const;
export type RunState = (typeof RUN_STATES)[number];
export type EndReason = (typeof END_REASONS)[number];
export const isTerminalRunState = (s: RunState): boolean =>
  (TERMINAL_RUN_STATES as readonly string[]).includes(s);

/**
 * What kind of work a tool call is, set on the server by each transport (it knows its own tool
 * names), so the web app reads one closed list instead of matching every harness's names.
 */
export const STEP_KINDS = [
  "terminal",
  "edit",
  "read",
  "search",
  "web",
  "skill",
  "app",
  "other",
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** One file a tool call changes, as the harness saw it. Raw, uncapped: the engine's RunLog bounds it. */
export interface HarnessDiff {
  path: string;
  /** Absent: a new file, or the harness did not say. */
  oldText?: string;
  newText: string;
}

export const HARNESS_ID_RE = /^[a-z][a-z0-9-]{1,30}$/;

export interface HarnessCapabilities {
  /** Supports `resume(conversationId)`. */
  resume: boolean;
  /** Can reach the MCP proxy. */
  tools: boolean;
  /**
   * `exact`: `cost` events carry what the provider billed. `estimated`: the adapter reports its
   * own estimate. `none`: no `cost` events; the engine estimates (architecture 4.3).
   */
  cost: "exact" | "estimated" | "none";
  /** Reports token counts in `usage` events. */
  usage: boolean;
  textDeltas: boolean;
  /** Can read image attachments by path. */
  images: boolean;
  /** Enforces a cost cap itself (Claude `--max-budget-usd`). */
  hardBudget: boolean;
  /** How long the proxy may hold one tool call before answering with a handle (architecture 7.3). */
  toolCallHoldMs: number;
  /** Emits `context` events, so the engine can tell when a conversation nears its limit. */
  contextUsage: boolean;
  /**
   * What happens when a conversation fills its context window.
   * `self`: the harness compacts by itself on resume and reports it with a `compacted` event;
   * the segment continues.
   * `engine`: the harness does not; the engine asks for a summary (`summaryRequest`), starts a
   * new conversation seeded with it, and records a new segment.
   */
  compaction: "self" | "engine";
  /**
   * Sends the prompts it would show a person for its own tools (shell, file, fetch) to the host's
   * MCP `permission` tool (Claude: `--permission-prompt-tool`): only then is that tool listed for
   * its runs. Absent = false.
   */
  permissionPrompt?: boolean;
  /**
   * Its adapter answers the agent's own permission requests in the host, through the
   * `RunPermissions` service (approval cards; the ACP bridge). Unless it also sets
   * `permissionPrompt`, the MCP `permission` tool is neither listed nor served for its runs: its
   * agent never calls it, only the model could. Absent = false.
   */
  hostPrompts?: boolean;
  /** Implements RunRequest.profile "untrusted" (design §6.1). Absent = false. */
  untrusted?: boolean;
  /**
   * Gives the run `RunRequest.extraDirs` besides its cwd (Claude: `--add-dir`). Absent = false:
   * the engine then gives it the default folder only.
   */
  extraDirs?: boolean;
  /**
   * Resumes a copy of a conversation (`RunRequest.fork`, Claude: `--fork-session`): the run sees
   * the conversation so far, and whatever it adds is not part of the original. Absent = false.
   */
  fork?: boolean;
  /**
   * Implements `RunRequest.autonomy` (design 9.3): skips its own permission prompts while its deny
   * list still holds, checked on the pinned CLI. Absent = false, and the engine never asks.
   */
  autonomy?: boolean;
  /**
   * Changes files in its folder without a permission request (Antigravity), so it cannot run
   * `permission: "read"`: its adapter refuses such a run. The engine then asks it nothing but a
   * guarded summary run (`permission: "edit"`, `purpose: "summary"`: every request refused) whose
   * folder is compared before and after and put back if it changed. Absent = false.
   */
  unaskedWrites?: boolean;
  /**
   * Compacts its own conversation when the engine asks (`compactRequest`: a resumed run whose
   * prompt is a bare `/compact`), whatever its automatic `compaction`. Absent = false: a manual
   * `/compact` then falls back to the engine's summary.
   */
  manualCompact?: boolean;
  /**
   * Compacts by itself without a `compacted` event (Antigravity): the engine detects compaction
   * from a sharp drop of `context.usedTokens` between two reports. Absent = false.
   */
  compactionDropDetect?: boolean;
}

/** The credential the engine's model proxy adds on the host side (S-01). */
export interface UpstreamAuth {
  /** e.g. https://api.anthropic.com */
  baseUrl: string;
  /** Added host-side by the model proxy; never in the child env. */
  headers: Record<string, string>;
  /** "POST /v1/messages" style allowlist. */
  routes: string[];
}

export interface HarnessModel {
  id: string;
  name: string;
  /** A hint for the router. */
  tier: "fast" | "balanced" | "deep";
  price?: {
    inputMicrousdPerMTok: number;
    outputMicrousdPerMTok: number;
    /** Cache reads (`usage.cacheReadTokens`). Absent: the input price. */
    cacheReadMicrousdPerMTok?: number;
    /** Cache writes (`usage.cacheWriteTokens`). Absent: the input price. */
    cacheWriteMicrousdPerMTok?: number;
    pricedAt: string;
  };
  /** The model's context limit, for harnesses whose `context` events carry no limit. */
  contextWindowTokens?: number;
  /**
   * The share of the context window (whole percent, 1 to 100) at which the harness compacts the
   * conversation on its own, when it takes one (#644). Absent: the harness does not take one.
   */
  compactAtPct?: number;
}

export interface HarnessHealth {
  status: "ok" | "unavailable";
  version?: string;
  message: string;
}

/** `edit`: may change files in the workdir. `read`: may not. v1 runs every session in `edit`. */
export const PERMISSION_MODES = ["edit", "read"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export interface RunLimits {
  timeoutMs: number;
  /** No event for this long ends the run. Stands still while a tool call is in flight or held. */
  idleTimeoutMs: number;
  maxTurns: number;
  maxCostMicrousd: number;
  killGraceMs: number;
}

/** Architecture section 4 defaults. `maxCostMicrousd` comes from the agent. */
export const DEFAULT_RUN_LIMITS: Omit<RunLimits, "maxCostMicrousd"> = {
  timeoutMs: 2 * 60 * 60_000,
  idleTimeoutMs: 5 * 60_000,
  maxTurns: 320,
  killGraceMs: 10_000,
};

/**
 * Per-process limits on a harness child and everything it starts (workspace container design 9.1,
 * W12), applied with `prlimit` after the privilege drop, so as the run user. Linux only.
 */
export interface ProcessLimits {
  /** RLIMIT_NPROC: processes and threads of the run user, every run of its space together. */
  processes: number;
  /** RLIMIT_DATA, bytes: private writable memory one process may map. */
  dataBytes: number;
  /** RLIMIT_FSIZE, bytes: the largest file one process may write. */
  fileBytes: number;
  /** RLIMIT_NOFILE: files one process may hold open. */
  openFiles: number;
}

/**
 * How the owner pays for a harness. `metered`: per token, so the run's cost is real money and the
 * dollar meter stops it. `subscription`: a flat plan, so the run's own cost is not a bill; it is
 * kept as an API-equivalent figure, and turns and wall-clock stop the run instead.
 */
export const BILLING_MODES = ["metered", "subscription"] as const;
export type BillingMode = (typeof BILLING_MODES)[number];

/**
 * The owner's declaration for a harness, from its plugin settings (not something the CLI can do,
 * so not a capability). `maxTurns` and `timeoutMs` apply to subscription runs, under the engine's
 * own limits. `estimateFactor` scales the engine's estimate for a harness that reports no cost.
 */
export interface HarnessBilling {
  mode: BillingMode;
  estimateFactor?: number;
  maxTurns?: number;
  timeoutMs?: number;
}

/**
 * Whether the host may answer an agent's permission requests itself. `ask`: every request goes to
 * the owner (or a stored rule). `auto`: the host allows what the run's own walls already confine,
 * and records each one on the run. The owner's declaration from the plugin's settings.
 */
export const APPROVAL_MODES = ["ask", "auto"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export interface RunAs {
  uid: number;
  gid: number;
}

export interface RunSkill {
  name: string;
  description: string;
  body: string;
  files?: { path: string; content: string }[];
}

/** The two grants of a computer run, decided separately (agent's computer design, section 2). */
export interface RunComputer {
  box: boolean;
  credential: boolean;
}

export interface RunRequest {
  runId: string;
  /** Sent on stdin where the CLI allows, never on argv if avoidable. */
  prompt: string;
  /** Paths relative to `workdir`. */
  attachments: { path: string; mime: string }[];
  /** The session checkout or scratch folder. The child's cwd. */
  workdir: string;
  /** The space's harness HOME (architecture 6.5). */
  home: string;
  /**
   * The agent's own memory folder (absolute, real path, architecture 6.4). It lives outside
   * `workdir` and is only linked in at `.polvo/memory/<agent>`, so an adapter that confines reads
   * and writes to `workdir` must allow this folder too, or the link points at a denied path.
   */
  memoryDir?: string | null;
  /**
   * The space's shared knowledge folder (absolute, real path; `<memory root>/_shared`, agent
   * memory design 3.1), which every trusted run of the space reads and writes. Like `memoryDir` it
   * lives outside `workdir`, linked in at `.polvo/memory/_shared`: an adapter allows it exactly
   * like `memoryDir`. Null for an untrusted run.
   */
  knowledgeDir?: string | null;
  /**
   * More folders the run may read and change besides `workdir`: the session's checkouts of the
   * agent's extra folders (absolute, real paths, all under the space's checkouts root). Set only for
   * a harness with `capabilities.extraDirs`; an adapter allows each exactly like `workdir`.
   */
  extraDirs?: string[];
  /**
   * The git mirrors of `workdir` and of each extra folder (absolute, real paths, under the space's
   * repos root), whose objects those checkouts borrow (`git clone --shared`). Read-only for the run.
   * An adapter has nothing to do with them; a sandbox launcher mounts them so git works inside.
   */
  mirrorDirs?: string[];
  /** Private per-run directory for config files. Whatever `prepare` writes there is removed by `cleanup`. */
  runDir: string;
  /**
   * The space's folder for state a harness keeps across runs (a CLI's chat store), absolute.
   * Outside `home`, owned by the host: the run's group (`runAs.gid`) may enter and read it but
   * not write it, so the adapter makes the folders it needs inside and gives each to that group
   * itself. Every run of the space gets the same one, whatever the harness: put state under a
   * folder named for the harness. Never set for an untrusted run, nor by an engine that predates
   * it: then keep no state across runs, or keep it where the adapter kept it before. A harness may
   * also keep short-lived per-run content under its own subfolder here, and must remove it when
   * the run ends, whichever way it ends.
   */
  stateDir?: string;
  /** Null on the first run of a session (a thread segment). */
  conversationId: string | null;
  model: string | null;
  /**
   * The agent's instructions plus the host lines that hold for the whole session (memory path,
   * branch, folders, tools). The same bytes on every run of a session, so a harness may send it as
   * the system prompt each time without busting the model's prompt cache.
   */
  instructions: string;
  /**
   * Per-run context for the model (the time, a carried summary or hand-over note, the record of
   * earlier turns): what changes between runs of one session. Delivered with this run's prompt,
   * at its start, never in the system prompt. Absent or empty: none.
   */
  context?: string;
  skills: RunSkill[];
  /** The MCP proxy for this run, and the app tools granted to it. Null: no app tools. */
  mcp: { name: "polvo"; url: string; token: string; tools: string[] } | null;
  permission: PermissionMode;
  /** False: the adapter also removes the harness's own web tools. */
  network: boolean;
  /** The EXACT child env; nothing is inherited (HAR-2). */
  env: Record<string, string>;
  limits: RunLimits;
  /** For harnesses whose cost is cumulative across resume. */
  priorCostMicrousd: number;
  /**
   * The agent's own compaction target (#644): a whole percent of the model's context window, 1 to
   * 100. Absent: the model's default. A harness that takes no target ignores it.
   */
  compactAtPct?: number;
  /** Null only in development (`POLVO_ISOLATION=none`). */
  runAs: RunAs | null;
  /**
   * `summary`: the engine is asking for a summary of the conversation so far (see
   * `summaryRequest`). Adapters may skip skills and tools for it. `compact`: the engine is asking
   * the harness to compact its own conversation (see `compactRequest`); the prompt is a bare
   * `/compact`, sent unframed. `isAuxiliaryPurpose` is true for both. Default `turn`.
   */
  purpose?: "turn" | "summary" | "compact";
  /**
   * Resume only, and only for a harness with `capabilities.fork`: continue a copy of the
   * conversation, so the original is left as it was. Used for short asks mid-conversation (a
   * writeup) that must not show up in the agent's next real turn.
   */
  fork?: boolean;
  /** Default "standard". "untrusted": design §6.1; only for a harness with `capabilities.untrusted`. */
  profile?: RunProfile;
  /** Set when the engine proxies the model API for this run: the adapter points the CLI at it. */
  modelProxy?: { url: string; token: string } | null;
  /**
   * Set when the run holds credential proxy grants (#394): its env has a base URL and a per-run
   * token for a saved key, never the key. `url` is the proxy's `http://127.0.0.1:<port>`, so a
   * sandbox forwards its port even when the harness has no `modelProxy`.
   */
  credentialProxy?: { url: string } | null;
  /**
   * Work without asking (design 9.3): the harness skips its own permission prompts. The uid wall,
   * the firewall, the model proxy and the engine's tool checks still hold; its deny list holds
   * only for its own file tools, since a shell command gets past it. Set only by the
   * engine's fail-closed gate, never by a plugin, and only for a harness with
   * `capabilities.autonomy`. Absent or false: the run is built exactly as before.
   */
  autonomy?: boolean;
  /**
   * A computer run (agent's computer design, section 2): set only by the engine's fail-closed
   * gate, on top of `autonomy`, never by a plugin. `box`: shell, network on, tool homes, test
   * database. `credential`: git and gh use the saved GitHub credential through the host broker.
   * The token is never in `env`, HOME, the checkout, or a tool answer. Absent or null: a standard
   * run, built exactly as before.
   */
  computer?: RunComputer | null;
  /**
   * Set by the engine only for a Sandcrab run that also has a read-only authority mount and is
   * not untrusted, read-only, or a summary. The shell checks that read command text stay off
   * then. Absent or false: those checks stay.
   */
  trustedSandbox?: boolean;
  /**
   * Host-owned directory mounted read-only into a trusted Sandcrab run. Not inside HOME, so it
   * does not cover a Codex or Antigravity sign-in. Absent: no authority mount.
   */
  authorityDir?: string;
  /**
   * The child's process limits (W12). Set by the engine for every run that has a run user;
   * `runHarnessProcess` applies them, so an adapter built on it needs to do nothing. Absent: none.
   */
  processLimits?: ProcessLimits | null;
}

export interface PreparedRun {
  /** Binary and arguments. Never contains the MCP token or any secret. */
  argv: string[];
  /** Written to stdin, which is then closed. Absent for a duplex harness (`runHarnessDuplex`). */
  stdin?: string;
  /**
   * `req.env` plus adapter-specific variables (auth token, MCP timeout). HOME may be replaced only
   * by a directory inside `req.runDir` (a run's own HOME, removed by `cleanup`).
   */
  env: Record<string, string>;
  /** Removes whatever `prepare` wrote, including files inside the workdir. Safe to call twice. */
  cleanup(): Promise<void>;
}

export type HarnessEvent =
  /** The conversation id to store on the session. At most once per run, before any text. */
  | { kind: "conversation"; id: string }
  /** `delta: true` appends to `messageId`; `delta: false` is the whole message and closes it. */
  | { kind: "text"; messageId: string; text: string; delta: boolean }
  /**
   * `origin: 'app'` marks the harness's echo of an MCP tool call; the engine drops it (architecture 5.3).
   * `update`: what an open call learned after its start (input, summary, kind, diff); never after
   * its `end`. Each field it carries replaces the one before.
   */
  | {
      kind: "tool";
      callId: string;
      name: string;
      phase: "start" | "update" | "end";
      origin: "harness" | "app";
      summary: string;
      input?: unknown;
      ok?: boolean;
      /** start/update. Named stepKind because `kind` is this union's tag. */
      stepKind?: StepKind;
      /** start/update: every file the call changes, latest text per path. */
      diff?: HarnessDiff[];
      /** end only: what the call printed. Raw: the engine redacts and cuts it. */
      output?: { text: string; exitCode?: number };
    }
  | { kind: "turn"; n: number }
  /**
   * Tokens the model read and wrote. `cacheReadTokens` and `cacheWriteTokens` are the part of
   * `inputTokens` read from or written to the provider's prompt cache, where the harness counts
   * them apart (priced apart: `HarnessModel.price`).
   */
  | {
      kind: "usage";
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      mode: "delta" | "total";
    }
  | { kind: "cost"; microusd: number; mode: "delta" | "total"; estimated: boolean }
  /** Tokens the conversation now holds. `limitTokens` null: unknown, use the model's `contextWindowTokens`. */
  | { kind: "context"; usedTokens: number; limitTokens: number | null }
  /** The harness compacted its own context (capability `compaction: 'self'`). */
  | {
      kind: "compacted";
      trigger: "auto" | "manual";
      /** Tokens the conversation held before compacting, when the harness says. */
      preTokens?: number;
      /** Tokens the conversation holds after compacting, when the harness says. */
      postTokens?: number;
      /** `postTokens` is the harness's own estimate, not a count from the provider. */
      postTokensEstimated?: boolean;
    }
  /** Exactly one per run that ended by itself, and the last event. Absent after a crash or cancel. */
  | {
      kind: "result";
      ok: boolean;
      text: string;
      stopReason: string;
      numTurns?: number;
      durationMs?: number;
    }
  /**
   * `retry: false`: a refusal before anything started (a planted file, a refused sign-in) that a
   * fresh attempt would meet again, so a resumed run does not start over (`failedHandle`).
   */
  | { kind: "error"; message: string; fatal: boolean; retry?: false };

export type HarnessEventKind = HarnessEvent["kind"];

export interface HarnessExit {
  code: number | null;
  signal: string | null;
  /** Raw; the caller redacts. */
  stderrTail: string;
}

export interface RunHandle {
  /** Ends when the process ends. Never throws. Single consumer. */
  events: AsyncIterable<HarnessEvent>;
  /** SIGTERM to the process group, SIGKILL after grace. Resolves when the tree is dead. Idempotent. */
  cancel(graceMs?: number): Promise<void>;
  exit: Promise<HarnessExit>;
  /**
   * The harness process, when one was started. It leads its own process group (pgid = pid), so
   * `kill(-pid)` reaches the whole tree. The engine records it so recovery can stop a harness
   * that outlived a crash of the host.
   */
  pid?: number;
  /** The binary started as `pid` (argv[0]). Recovery signals the group only if it still runs this. */
  command?: string;
}

export interface Harness {
  /** `^[a-z][a-z0-9-]{1,30}$`, unique in a space: `claude`, `cursor`. */
  id: string;
  name: string;
  capabilities: HarnessCapabilities;
  /** Hosts the harness itself must reach (egress allowlist, architecture 7.4). */
  modelHosts: string[];
  models(): Promise<HarnessModel[]>;
  /** Never throws: a missing binary or login is `status: 'unavailable'` with an actionable message (HAR-6). */
  probe(opts: { binary?: string; env: Record<string, string> }): Promise<HarnessHealth>;
  /** Writes per-run config and returns the command line. No process is started. */
  prepare(req: RunRequest): Promise<PreparedRun>;
  /** `req.conversationId` is null. */
  start(req: RunRequest): Promise<RunHandle>;
  /** `req.conversationId` is set. Rejects if `!capabilities.resume`. */
  resume(req: RunRequest): Promise<RunHandle>;
  /**
   * Lends the credential the model proxy adds (S-01) to `fn` (the engine's `ModelProxy.grant`)
   * and returns what `fn` returns. Null, without calling `fn`: this harness can't use the proxy
   * (e.g. a keychain login). A lender, not a getter: a stored secret is decrypted only inside
   * `PluginSecrets.use`, whose guard refuses a result that carries it, so `fn` must not return it.
   */
  withUpstreamAuth?<T>(fn: (auth: UpstreamAuth) => T | Promise<T>): Promise<T | null>;
  /** How the owner pays for this harness. Absent: `metered`. Read at the start of every run. */
  billing?: HarnessBilling;
  /**
   * How the owner wants this harness's permission requests answered (`APPROVAL_MODES`), from its
   * plugin settings. Read at the start of every run, like `billing`. Absent: `ask`.
   */
  approvals?: ApprovalMode;
  /**
   * For a harness with no model-proxy route, whose runs hold its sign-in in their environment:
   * whether its runs may work without asking on the sign-in now in use. `true`: it is this
   * space's own sign-in or a stored key; the engine's gate then lets its runs through without the
   * proxy grant (the agent can read and copy that sign-in). The engine's run-env guard keeps raw
   * credentials apart from such runs, but not the space's other own sign-ins: any run that works
   * without asking may read those. `false`: another sign-in is in use (a developer's
   * login), so its runs ask as usual. Absent: the harness never runs this way. Read at the start
   * of every run, like `approvals`.
   */
  ownLoginAutonomy?: boolean;
  /**
   * Env names the harness reads for its own sign-in or removes from its agent's commands (#394).
   * The engine never sets one of them for the run's own use: a credential proxy key whose
   * variables are listed here is left out of the run and of its prompt. Absent: none.
   */
  reservedEnv?: readonly string[];
  /**
   * Whether this run's agent sends its prompts to the MCP `permission` tool, for a harness where
   * that differs per run (Claude with the `acp` transport: only the runs that stay on the CLI).
   * Read once the run's request is built. Absent: `capabilities.permissionPrompt`.
   */
  permissionToolFor?(req: RunRequest): boolean;
  /**
   * The harness contract the adapter implements. When set, the kernel refuses any value other
   * than `HARNESS_CONTRACT_VERSION` at registration. Absent: the current contract.
   */
  contractVersion?: number;
}

/** An environment variable's name. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A harness's invariants, as sentences (H-08, H-09). */
export function checkHarness(h: Harness): string[] {
  const problems: string[] = [];
  if (typeof h.name !== "string" || !h.name) problems.push("name is required");
  if (h.contractVersion !== undefined && h.contractVersion !== HARNESS_CONTRACT_VERSION)
    problems.push(
      `written for harness contract ${String(h.contractVersion)}, this kernel implements ${HARNESS_CONTRACT_VERSION}`,
    );
  const caps = harnessCapabilitiesSchema.safeParse(h.capabilities);
  if (!caps.success)
    problems.push(
      `capabilities: ${caps.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
    );
  if (h.billing !== undefined && !(BILLING_MODES as readonly string[]).includes(h.billing.mode))
    problems.push(`billing.mode must be one of ${BILLING_MODES.join(", ")}`);
  if (h.approvals !== undefined && !(APPROVAL_MODES as readonly string[]).includes(h.approvals))
    problems.push(`approvals must be one of ${APPROVAL_MODES.join(", ")}`);
  if (h.ownLoginAutonomy !== undefined && typeof h.ownLoginAutonomy !== "boolean")
    problems.push("ownLoginAutonomy must be a boolean");
  if (!Array.isArray(h.modelHosts) || !h.modelHosts.every((x) => typeof x === "string"))
    problems.push("modelHosts must be a list of host names");
  if (
    h.reservedEnv !== undefined &&
    (!Array.isArray(h.reservedEnv) || !h.reservedEnv.every((x) => typeof x === "string" && ENV_NAME.test(x)))
  )
    problems.push("reservedEnv must be a list of variable names");
  for (const fn of ["models", "probe", "prepare", "start", "resume"] as const)
    if (typeof h[fn] !== "function") problems.push(`${fn}() is required`);
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Summaries without a new contract method.
//
// When a harness has `compaction: 'engine'` and a segment nears its limit, the engine obtains the
// summary through an ordinary run: `harness.resume(summaryRequest(req))` on the old conversation.
// The summary is the `text` of that run's `result` event. A harness without `resume` cannot be
// asked; the engine then builds the summary from the stored transcript itself.
// ---------------------------------------------------------------------------------------------

export interface SummaryPromptOptions {
  /** Lower word bound of the note; default 520. */
  targetWordsLow?: number;
  /** Upper word bound of the note; default 680. */
  targetWordsHigh?: number;
  /** An earlier summary leads the conversation: merge new work into it. */
  hasEarlierSummary?: boolean;
}

/** The hand-over note prompt: seven fixed sections, sized by the word bounds. */
export function buildSummaryPrompt(opts: SummaryPromptOptions = {}): string {
  const low = opts.targetWordsLow ?? 520;
  const high = opts.targetWordsHigh ?? 680;
  const lines = [
    "This conversation is about to continue in a fresh context. Write the hand-over note for it.",
    `Reply in plain text, ${low}\u2013${high} words, with exactly these sections:`,
    "## Goal & requirements",
    "Quote constraints, preferences and exact IDs or numbers verbatim.",
    "## Decisions & dead ends",
    "Choices made, alternatives tried and dropped, corrections from the owner.",
    "## Files",
    "Exact paths edited and key files read, with symbols or lines and what changed.",
    "## Commands, tests & checks",
    "Exact commands run, pass or fail outcomes, and exact unresolved error messages.",
    "## Current state",
    "Branch, uncommitted or committed state, what works and what is broken or unverified.",
    "## Progress",
    "Done (with the exact values and IDs needed later); In progress / Remaining; Next step.",
    "## Standing instructions",
    "Owner rules and boundaries still in force.",
  ];
  if (opts.hasEarlierSummary) {
    lines.push(
      "An earlier summary leads this conversation. Merge the new work into it section by section; do not re-summarize its older facts into vaguer prose.",
    );
  }
  lines.push("Reply with the note only. Do not call tools. Do not change files.");
  return lines.join("\n");
}

export const SUMMARY_PROMPT = buildSummaryPrompt();

/** Turns the request of a segment's next run into the request for its summary. */
export function summaryRequest(req: RunRequest): RunRequest {
  return {
    ...req,
    purpose: "summary",
    autonomy: false,
    prompt: SUMMARY_PROMPT,
    // A host question, not a turn of the conversation: no per-run context.
    context: undefined,
    attachments: [],
    skills: [],
    mcp: null,
    permission: "read",
    network: false,
    limits: {
      ...req.limits,
      timeoutMs: Math.min(req.limits.timeoutMs, 5 * 60_000),
      idleTimeoutMs: Math.min(req.limits.idleTimeoutMs, 2 * 60_000),
      maxTurns: Math.min(req.limits.maxTurns, 4),
    },
  };
}

/**
 * True for a run where the engine asks the harness about its conversation rather than continuing
 * it (`summary`, `compact`). Adapters skip skills, tools, framing and folder access for these.
 */
export function isAuxiliaryPurpose(purpose: RunRequest["purpose"]): boolean {
  return purpose === "summary" || purpose === "compact";
}

/**
 * Turns the request of a segment's next run into a request that the harness compact its own
 * conversation (for `harness.resume`): read-only, no tools, a bare `/compact` that is never framed.
 * Only for a harness with `capabilities.manualCompact`.
 */
export function compactRequest(req: RunRequest): RunRequest {
  return { ...summaryRequest(req), purpose: "compact", prompt: "/compact" };
}

// ---------------------------------------------------------------------------------------------
// Schemas. Adapters build events by hand; the engine and the conformance suite check them here.
// ---------------------------------------------------------------------------------------------

const count = z.number().int().nonnegative();

export const harnessEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("conversation"), id: z.string().min(1) }),
  z.strictObject({
    kind: z.literal("text"),
    messageId: z.string().min(1),
    text: z.string(),
    delta: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("tool"),
    callId: z.string().min(1),
    name: z.string().min(1),
    phase: z.enum(["start", "update", "end"]),
    origin: z.enum(["harness", "app"]),
    summary: z.string(),
    input: z.unknown().optional(),
    ok: z.boolean().optional(),
    stepKind: z.enum(STEP_KINDS).optional(),
    diff: z
      .array(
        z.strictObject({ path: z.string(), oldText: z.string().optional(), newText: z.string() }),
      )
      .optional(),
    output: z.strictObject({ text: z.string(), exitCode: z.number().int().optional() }).optional(),
  }),
  z.strictObject({ kind: z.literal("turn"), n: z.number().int().positive() }),
  z.strictObject({
    kind: z.literal("usage"),
    inputTokens: count,
    outputTokens: count,
    cacheReadTokens: count.optional(),
    cacheWriteTokens: count.optional(),
    mode: z.enum(["delta", "total"]),
  }),
  z.strictObject({
    kind: z.literal("cost"),
    microusd: count,
    mode: z.enum(["delta", "total"]),
    estimated: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("context"),
    usedTokens: count,
    limitTokens: z.number().int().positive().nullable(),
  }),
  z.strictObject({
    kind: z.literal("compacted"),
    trigger: z.enum(["auto", "manual"]),
    preTokens: count.optional(),
    postTokens: count.optional(),
    postTokensEstimated: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("result"),
    ok: z.boolean(),
    text: z.string(),
    stopReason: z.string(),
    numTurns: count.optional(),
    durationMs: z.number().nonnegative().optional(),
  }),
  z.strictObject({
    kind: z.literal("error"),
    message: z.string(),
    fatal: z.boolean(),
    retry: z.literal(false).optional(),
  }),
]);

export const harnessCapabilitiesSchema = z.strictObject({
  resume: z.boolean(),
  tools: z.boolean(),
  cost: z.enum(["exact", "estimated", "none"]),
  usage: z.boolean(),
  textDeltas: z.boolean(),
  images: z.boolean(),
  hardBudget: z.boolean(),
  toolCallHoldMs: z.number().int().positive(),
  contextUsage: z.boolean(),
  compaction: z.enum(["self", "engine"]),
  permissionPrompt: z.boolean().optional(),
  hostPrompts: z.boolean().optional(),
  untrusted: z.boolean().optional(),
  extraDirs: z.boolean().optional(),
  fork: z.boolean().optional(),
  autonomy: z.boolean().optional(),
  unaskedWrites: z.boolean().optional(),
  manualCompact: z.boolean().optional(),
  compactionDropDetect: z.boolean().optional(),
});

export const harnessModelSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  tier: z.enum(["fast", "balanced", "deep"]),
  price: z
    .strictObject({
      inputMicrousdPerMTok: count,
      outputMicrousdPerMTok: count,
      cacheReadMicrousdPerMTok: count.optional(),
      cacheWriteMicrousdPerMTok: count.optional(),
      pricedAt: z.string().min(1),
    })
    .optional(),
  contextWindowTokens: z.number().int().positive().optional(),
  compactAtPct: z.number().int().min(1).max(100).optional(),
});

export const harnessHealthSchema = z.strictObject({
  status: z.enum(["ok", "unavailable"]),
  version: z.string().optional(),
  message: z.string(),
});
