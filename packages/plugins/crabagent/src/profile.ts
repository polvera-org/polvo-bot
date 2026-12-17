// The crabagent profile: Sandcrab's own coding agent, one native binary speaking ACP v1 on stdio.
// A profile is data and pure functions: it never spawns and never reads the disk. Two ways to run:
//
// The binary is `crab` since Sandcrab 0.5.0 (#766); the plugin, harness and settings keep the id
// `crabagent`. Every variable it reads is `SANDCRAB_AGENT_*`: 0.5.0 reads no `CRABAGENT_*` one.
//
// `polvo` (the default, #295): `crab acp --host-sandbox`. Its tools run in its own process,
// so polvo's per-run isolation is its whole boundary: like any other agent CLI the process starts
// on the run launcher (no `placement`), as the space's run user under POLVO_ISOLATION=users or in
// the run's Sandcrab sandbox under POLVO_ISOLATION=sandcrab. What crabagent cannot enforce there,
// polvo does:
// - Read-only folders: crabagent refuses a write into `_meta.sandcrab.readOnlyDirectories` in its
//   file tools only; `bash` writes as the run user. The mirrors are read-only for that user at the
//   OS level (host-owned, group read-only; a read-only mount in a sandbox: the launch spec gives
//   them `ro`). No run user (POLVO_ISOLATION=none): no wall at all, so the run is refused.
// - Leftovers: a program that calls `setsid`, or outlives a crabagent killed with SIGKILL, is
//   ended by the run user's sweep when the space's last run ends, or with the run's sandbox.
// - The flags this mode refuses (`--template`, `--network`, `--env`) and `SANDCRAB_BACKEND` are
//   never passed; nor `SANDCRAB_CRABD`, `--templates-dir` or the owner's `SANDCRAB_HOME`.
// - Keys: the state root (`SANDCRAB_HOME`) is a new empty per-run folder, so no key saved by
//   `/login` is in it, and only the model proxy's token is in the environment: a provider the
//   proxy cannot carry, or a run it was not granted, is refused (`crabagentKeyRefusal`).
// - A computer run (#345): crabagent hands its `bash` and `process_start` commands its own
//   environment less the model key variables (sandcrab v0.4.2, `acp/host.rs` `model_key_vars`,
//   `sandcrab-guest` `tools/exec.rs`), and changes neither HOME nor PATH. Its process gets the
//   engine's env unchanged (`@polvo/acp`'s `checkComputerLaunch`), so its commands see HOME, PATH
//   with the agent's shims first, git and the broker's variables, as Claude Code's do. It reads
//   nothing in HOME: its state root is `SANDCRAB_HOME`, the run's own. Its binary comes from the
//   harness root, where the recipe installs it.
//
// `libkrun` and `docker` (for a computer one person owns, POLVO_ISOLATION=none):
// `crab --template <template> acp`. The agent's process runs none of the run's work. Each
// session gets a Sandcrab sandbox the agent creates itself, with the session's folders mounted
// at their own paths, and every file and command tool runs there. So:
// - `placement: "host"`: the process starts on the host as the space's run user even when harness
//   runs are sandboxed (`POLVO_ISOLATION=sandcrab`); it isolates its own tools. polvo's MCP token,
//   and the model key of a provider the model proxy cannot carry, stay in that process: crabagent
//   passes a sandbox only what `--env` names, and this profile never passes `--env`.
// - `sessionDirs`: the memory folders and the git mirrors are session folders too, or the links in
//   the checkout (`.polvo/memory/...`) and `git` would point at paths the sandbox does not have.
//   The mirrors are read-only (`_meta.sandcrab.readOnlyDirectories`).
// - Modes: `ask` for both run kinds. Every call that can change something is a request polvo
//   answers; `auto` is never current.
//
// Skills (#488): the base stages the run's skills as SKILL.md folders (`@polvo/acp`'s
// `skills: "index"`), in `CRABAGENT_SKILLS_STATE_DIR` of the space's state folder, and appends an
// index of them to the instructions; the folder is a session folder, read-only and an allowed
// root. Since Sandcrab 0.4.0 crabagent also loads `.agents/skills` from every session folder
// itself, which would list each staged skill twice; `SANDCRAB_AGENT_HOST_OWNED=skills`
// (`CRABAGENT_HOST_OWNED`, the constant) tells it polvo owns skills, so it loads none. That switch turns off
// crabagent's skill loading and nothing else (Sandcrab v0.4.2, `host_mode.rs`; `acp/server.rs`
// reads `skills` only to skip loading and the resume note). `CRABAGENT_SKILLS` and
// `CRABAGENT_HOST_OWNED` change together.
//
// Everything reaches the agent through the environment (no `.env` file is read in ACP mode, no
// secret on argv):
//   SANDCRAB_AGENT_PROVIDER, _BASE_URL, _MODEL                  the model provider (the base URL
//                                                               is the model proxy's when routed)
//   <the provider's key variable>                               the model proxy's token, else the key
//   SANDCRAB_BACKEND                                            docker | libkrun (not for polvo)
//   SANDCRAB_HOST_PROXY_KEY_VARS                                polvo only: key variables holding a granted proxy token
//   SANDCRAB_HOME, SANDCRAB_CRABD                               optional, from the plugin settings;
//                                                               for polvo, SANDCRAB_HOME is per run
// and one path on argv, `--templates-dir <dir>`, when the setting names one (not for polvo).
//   SANDCRAB_AGENT_SESSIONS_DIR                                 the session journals (resume)
//   SANDCRAB_AGENT_ACP_MODE, _PERMISSION_TIMEOUT_SECS           ask; how long a request may wait
//   SANDCRAB_AGENT_MCP_CALL_TIMEOUT_SECS                        longer than polvo holds a tool call
//   SANDCRAB_AGENT_ALLOWED_ROOTS                                the session's folders, nothing else
//   SANDCRAB_AGENT_CONTEXT_WINDOW                               the model's window, when known
//   SANDCRAB_AGENT_COMPACT_AT                                   the compaction target, always
//   SANDCRAB_AGENT_HOST_OWNED                                   `skills`: polvo gives the skills
import { isAbsolute, join } from "node:path";

import { CREDENTIAL_PROXY_SPECS, isCredentialProxyToken, isRecord } from "@polvo/base";
import { AcpError, acpSkillsRoot, type AcpAuth, type AcpCompaction, type AcpFailure, type AcpHomes, type AcpProfile, type LaunchInput, type ToolCallView } from "@polvo/acp";
import type { HarnessCapabilities, HarnessModel, RunRequest, UpstreamAuth } from "@polvo/kernel";

import { CRABAGENT_DEFAULT_COMPACT_AT, CRABAGENT_PROVIDER_MODELS, compactAtPct, type CrabagentProvider } from "./models.js";

export const CRABAGENT_HARNESS_ID = "crabagent";
/** The `bins` key of the binary, and the recipe id (`POLVO_CRABAGENT_BIN`). */
export const CRABAGENT_BIN = "crabagent";
/** The command when no path is set: the binary's own name since Sandcrab 0.5.0. */
export const CRAB_COMMAND = "crab";

/** Both run kinds use `ask`: polvo's read/edit is enforced by the host's answers. */
export const CRABAGENT_MODES = { read: "ask", edit: "ask" } as const;
/** `auto` runs every call without asking. */
export const CRABAGENT_FORBIDDEN_MODES = ["auto"];

/** `polvo`: polvo's own isolation (`acp --host-sandbox`). `libkrun`, `docker`: crabagent's own sandbox. */
export const CRABAGENT_BACKENDS = ["polvo", "libkrun", "docker"] as const;
export type CrabagentBackend = (typeof CRABAGENT_BACKENDS)[number];
export const CRABAGENT_DEFAULT_BACKEND: CrabagentBackend = "polvo";

/** The per-run state root of a `polvo` run (`SANDCRAB_HOME`), in the run's folder: new and empty each run. */
export const CRABAGENT_STATE_DIR = "sandcrab-home";

export const CRABAGENT_DEFAULT_TEMPLATE = "ts-dev";

/**
 * The variable each provider's key is read from (crab's defaults; `SANDCRAB_AGENT_API_KEY_ENV`
 * stays unset). `opencode` and `subq` run on the `openai-compatible` client (`modelClientEnv`),
 * which reads `OPENAI_API_KEY`.
 */
export const CRABAGENT_KEY_ENV: Record<CrabagentProvider, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  opencode: "OPENAI_API_KEY",
  "opencode-go": "OPENCODE_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  "openai-compatible": "OPENAI_API_KEY",
  openai: "OPENAI_API_KEY",
  subq: "OPENAI_API_KEY",
};

/** The model hosts of the providers with a fixed address. */
export const CRABAGENT_PROVIDER_HOSTS: Record<CrabagentProvider, string[]> = {
  anthropic: ["api.anthropic.com"],
  opencode: ["opencode.ai"],
  "opencode-go": ["opencode.ai"],
  openrouter: ["openrouter.ai"],
  "openai-compatible": [],
  openai: ["api.openai.com"],
  subq: ["api.subq.ai"],
};

export const ANTHROPIC_API_BASE = "https://api.anthropic.com";

/**
 * How the engine's model proxy reaches a provider with a fixed address, so the run holds a per-run
 * token and the key stays host-side. The upstreams and routes are the ones pi's providers use
 * (`@polvo/plugin-pi`, `providers.ts`). What crab sends (`crates/sandcrab-agent/src/llm/`):
 *   anthropic   <ANTHROPIC_BASE_URL>/v1/messages           x-api-key: <token>
 *   openrouter  <SANDCRAB_AGENT_BASE_URL>/chat/completions authorization: Bearer <token>
 *   opencode    <SANDCRAB_AGENT_BASE_URL>/chat/completions authorization: Bearer <token>
 *   opencode-go <SANDCRAB_AGENT_BASE_URL>/chat/completions authorization: Bearer <token>
 * crab sends `x-opencode-session` to Go on each request; the proxy forwards it (it drops only
 * credential and hop-by-hop headers).
 *   openai      <SANDCRAB_AGENT_BASE_URL>/responses        authorization: Bearer <token>
 * The run's base URL is the proxy's plus `proxyPath`, so the path lands on the one route.
 */
export interface CrabagentUpstream {
  /** The provider's fixed base URL: crab's own default for a preset (`llm/provider.rs`). */
  defaultBaseUrl: string;
  /** What the proxy forwards to. */
  baseUrl: string;
  /** The proxy's allowlist: the one call crabagent's client makes, nothing else. */
  routes: readonly string[];
  /** Added to the proxy's URL in the run's base URL. */
  proxyPath: "" | "/v1";
  /** The header the proxy adds for the key. */
  headers: (secret: string) => Record<string, string>;
}

const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });

/** No `openai-compatible`: its address is the owner's own, and the proxy forwards to fixed upstreams only. */
export const CRABAGENT_UPSTREAMS: Readonly<Partial<Record<CrabagentProvider, CrabagentUpstream>>> = {
  anthropic: {
    defaultBaseUrl: ANTHROPIC_API_BASE,
    baseUrl: ANTHROPIC_API_BASE,
    routes: ["POST /v1/messages"],
    proxyPath: "",
    headers: (secret) => ({ "x-api-key": secret }),
  },
  openrouter: {
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    baseUrl: "https://openrouter.ai/api",
    routes: ["POST /v1/chat/completions"],
    proxyPath: "/v1",
    headers: bearer,
  },
  opencode: {
    defaultBaseUrl: "https://opencode.ai/inference/openai/v1",
    baseUrl: "https://opencode.ai/inference/openai",
    routes: ["POST /v1/chat/completions"],
    proxyPath: "/v1",
    headers: bearer,
  },
  // OpenCode Go, the subscription (crab's `opencode-go` preset, Sandcrab 0.5.0 `docs/crab.md`).
  "opencode-go": {
    defaultBaseUrl: "https://opencode.ai/inference/go/openai/v1",
    baseUrl: "https://opencode.ai/inference/go/openai",
    routes: ["POST /v1/chat/completions"],
    proxyPath: "/v1",
    headers: bearer,
  },
  subq: {
    defaultBaseUrl: "https://api.subq.ai/v1",
    baseUrl: "https://api.subq.ai",
    routes: ["POST /v1/chat/completions"],
    proxyPath: "/v1",
    headers: bearer,
  },
  openai: {
    defaultBaseUrl: "https://api.openai.com/v1",
    baseUrl: "https://api.openai.com",
    routes: ["POST /v1/responses"],
    proxyPath: "/v1",
    headers: bearer,
  },
};

const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/**
 * The proxy route of a run's provider, or null when the proxy cannot carry it: `openai-compatible`,
 * and a preset given another base URL than crabagent's default (an address the proxy does not know).
 */
export function crabagentRouteOf(o: Pick<CrabagentProfileOptions, "provider" | "baseUrl">): CrabagentUpstream | null {
  const up = CRABAGENT_UPSTREAMS[o.provider];
  if (!up) return null;
  return !o.baseUrl || sameUrl(o.baseUrl, up.defaultBaseUrl) ? up : null;
}

/** Whether crabagent's tools run in a Sandcrab sandbox crabagent makes, apart from its process. */
export const isOwnSandbox = (backend: CrabagentBackend | null): boolean => backend === "docker" || backend === "libkrun";

/**
 * What a `polvo` process gets in the key's variable outside a run (the health check): `session/new`
 * needs one to be there and checks nothing else (no request is sent), so the probe still says
 * whether crabagent starts a conversation, and the key stays with polvo.
 */
export const PROBE_KEY = "polvo-probe-not-a-key";

export const NO_RUN_USER =
  "crabagent's tools run in its own process with polvo's isolation, and this install runs agents as polvo's own user (POLVO_ISOLATION=none): nothing would keep its commands out of the read-only folders or end what they leave running. Choose libkrun or docker as the Sandcrab backend under Advanced on the crabagent plugin page.";

export const UNROUTABLE_PROVIDER =
  "crabagent's tools run in its own process here, so it may not hold a provider key, and polvo's model proxy cannot reach this provider or base URL. Choose OpenRouter, OpenAI, OpenCode Go, OpenCode Console, SubQ or Anthropic, with no base URL, on the crabagent plugin page.";
/**
 * A routed run the engine gave no proxy token. The profile sees only `req.modelProxy`, not why it
 * is missing: no API key saved (the upstream auth gave none), the proxy off or down, or a failed
 * grant. So the sentence names both fixes.
 */
export const NO_MODEL_PROXY =
  "The run could not go through polvo's model proxy: no API key is saved on the crabagent plugin page, or the proxy is off or down. crabagent's tools run in its own process here, so it may not hold the provider key itself. The run was not started.";

/**
 * The owner's rule for crabagent (#291): where its tools run in its own process (polvo's isolation,
 * `crab acp --host-sandbox`), a command running as the same user could read the process's
 * environment, so the process never holds a real key. Only a provider the proxy routes, on a run
 * the engine granted the proxy, starts there. In crabagent's own sandbox (docker, libkrun) no tool
 * runs beside the key, and an unroutable provider keeps it in the process's environment.
 */
export function crabagentKeyRefusal(
  o: Pick<CrabagentProfileOptions, "provider" | "baseUrl">,
  run: { ownSandbox: boolean; proxied: boolean },
): string | null {
  if (run.ownSandbox) return null;
  if (!crabagentRouteOf(o)) return UNROUTABLE_PROVIDER;
  return run.proxied ? null : NO_MODEL_PROXY;
}

/**
 * How long crabagent waits for an answer to a permission request before it counts as refused. An
 * owner may answer a card hours later; polvo's own run limits end a run long before this does.
 */
export const CRABAGENT_PERMISSION_TIMEOUT_SECS = 24 * 60 * 60;

/**
 * How long the process may stay after the result before its group is killed: on stdin's end
 * crabagent destroys the session's sandbox, and it is gone at the latest 8 s after (its own
 * bound, in every state). Half a second more, so a process that keeps its word is never killed.
 * Measured with a Docker container (README, "Checked against"): 1.1 to 1.9 s.
 */
export const CRABAGENT_SETTLE_MS = 8500;

/** How long to wait after the result: crabagent's own sandbox needs CRABAGENT_SETTLE_MS; polvo's, the ACP default. */
export const crabagentSettleMs = (backend: CrabagentBackend | null): number | undefined =>
  isOwnSandbox(backend) ? CRABAGENT_SETTLE_MS : undefined;

/**
 * How long polvo holds one call of its own tool (an approval the owner has not answered) before
 * it answers "pending" and the agent asks again with `wait`.
 */
export const CRABAGENT_TOOL_CALL_HOLD_MS = 180_000;
/**
 * `SANDCRAB_AGENT_MCP_CALL_TIMEOUT_SECS`: how long crabagent waits for one MCP call (its default is
 * 120). The longer of the two, by a minute: polvo always answers by the hold above, so the agent
 * never gives up (`mcp_timeout`) on a call polvo is still holding for the owner.
 */
export const CRABAGENT_MCP_CALL_TIMEOUT_SECS = CRABAGENT_TOOL_CALL_HOLD_MS / 1000 + 60;

/**
 * `SANDCRAB_AGENT_MAX_TURNS`: the most model requests crabagent makes in one turn of its own
 * (`--max-turns`). Beyond it
 * crabagent stops the turn with `max_turn_requests` and says so; polvo's own run limits
 * (`DEFAULT_RUN_LIMITS`: 320 turns, 2 h) still end the run on top.
 */
export const CRABAGENT_MAX_TURNS_ENV = "SANDCRAB_AGENT_MAX_TURNS";
/**
 * `SANDCRAB_AGENT_CONTEXT_WINDOW` (`--context-window`): the model's window in tokens.
 */
export const CRABAGENT_CONTEXT_WINDOW_ENV = "SANDCRAB_AGENT_CONTEXT_WINDOW";
/**
 * `SANDCRAB_AGENT_COMPACT_AT` (`--compact-at`, Sandcrab v0.4.2): compact when the conversation
 * takes this percent of the window less the answer's reserve. crabagent reads 0 as never; polvo
 * passes 1 to 100 only.
 */
export const CRABAGENT_COMPACT_AT_ENV = "SANDCRAB_AGENT_COMPACT_AT";
/** The most crabagent's `--max-turns` takes: a u32 (its parser refuses more). */
export const CRABAGENT_MAX_TURNS_MAX = 4_294_967_295;

export const NOT_SIGNED_IN =
  "crabagent has no API key. Paste the key of the chosen provider on the crabagent plugin page.";

export const NO_BACKEND =
  "crabagent's Sandcrab backend is not one it knows. Choose one under Advanced on the crabagent plugin page.";
export const NO_MODEL =
  "crabagent has no model for this provider. Give the agent a model, or list models on the crabagent plugin page.";
export const NO_BASE_URL =
  "crabagent has no base URL. An OpenAI-compatible provider needs one (ending in /v1) on the crabagent plugin page.";

export interface CrabagentProfileOptions {
  provider: CrabagentProvider;
  /** For `openai-compatible` (required) and the presets (another address of the same API). Never for `anthropic`. */
  baseUrl: string | null;
  /** Null: a backend that is not one of CRABAGENT_BACKENDS, and every run is refused. */
  backend: CrabagentBackend | null;
  template: string;
  models: HarnessModel[];
  /** `SANDCRAB_HOME`: where the template pins live. Null: crabagent's default under the run's HOME. */
  sandcrabHome: string | null;
  /** `SANDCRAB_CRABD`. Null: crabagent's own lookup. */
  crabd: string | null;
  /**
   * `--templates-dir`: the folder holding the template (`<dir>/<template>/sandcrab.toml`). Null:
   * crabagent looks in `./templates` of the run's workdir, then `<SANDCRAB_HOME>/templates`.
   */
  templatesDir: string | null;
  /**
   * The context window of a model with none of its own (`contextWindowTokens`), in tokens. Null:
   * crabagent's own figure (per model family, else 128000).
   */
  contextWindow?: number | null;
  /**
   * The compaction target of a model not in `models` (each listed model carries its own). Null:
   * crabagent's own default.
   */
  compactAt?: number | null;
  /**
   * `SANDCRAB_AGENT_MAX_TURNS`: the most model requests crabagent makes in one turn of its own,
   * before it stops with `max_turn_requests`. Null: not set, crabagent's own default.
   */
  maxTurns?: number | null;
}

/** The providers whose runs crabagent gives a cost for (`_meta.sandcrab.runCostUsd`). */
const costReported = (provider: CrabagentProvider): boolean => provider === "anthropic" || provider === "openrouter";

export function capabilitiesOf(provider: CrabagentProvider): HarnessCapabilities {
  return {
    resume: true,
    tools: true,
    // crabagent prices Anthropic's models itself and passes on what OpenRouter says it billed
    // (`usage.cost`); any other provider has no cost, and the engine estimates.
    cost: costReported(provider) ? "exact" : "none",
    usage: true,
    textDeltas: true,
    images: false,
    hardBudget: false,
    toolCallHoldMs: CRABAGENT_TOOL_CALL_HOLD_MS,
    contextUsage: true,
    // crabagent compacts its own conversation (at 80 % of the window, and when a request does
    // not fit) and says so in a `compaction_update` (its counts in `_meta.sandcrab`) or, older, in a
    // `usage_update`. Since Sandcrab 0.4.2 (sandcrab#135) a bare `/compact` in `session/prompt`
    // compacts it on request, with no model turn of its own (host-mode §5.7). A compact run gets no
    // skills index (`isAuxiliaryPurpose`), so its appended prompt differs from the chat's and the
    // provider's prompt cache misses once for it.
    compaction: "self",
    manualCompact: true,
    // crabagent asks through the ACP bridge (`RunPermissions`), never the MCP `permission` tool.
    permissionPrompt: false,
    hostPrompts: true,
    extraDirs: true,
    autonomy: true,
  };
}

/** The host name of a base URL, or null when it is not an http(s) URL. */
export function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname ? u.hostname : null;
  } catch {
    // ignore: not a URL, so no host
    return null;
  }
}

/** The hosts a run's model traffic goes to: the provider's, or the base URL's when one is set. */
export function modelHostsOf(o: Pick<CrabagentProfileOptions, "provider" | "baseUrl">): string[] {
  const own = o.provider === "anthropic" ? null : hostOf(o.baseUrl);
  return own ? [own] : [...CRABAGENT_PROVIDER_HOSTS[o.provider]];
}

/**
 * The session journals: under the space's state folder, kept across runs (a resume reads them),
 * else under the run's folder (nothing survives the run). HOME stays the engine's.
 *
 * polvo makes the folder above (its own, writable by the run's group) and crabagent makes
 * `sessions` in it: crabagent exits at start when its sessions folder belongs to another user,
 * and a folder polvo made belongs to polvo's user, not to the run user the process runs as.
 */
export function crabagentHomes(req: RunRequest, backend: CrabagentBackend | null = null): AcpHomes {
  const own = join(req.stateDir ?? req.runDir, CRABAGENT_HARNESS_ID);
  // `polvo`: a state root of the run's own, made new (an earlier attempt's is removed first) and
  // removed with the run, so it holds no key `/login` saved; never the owner's, never HOME's.
  const stateRoot = backend === "polvo" ? join(req.runDir, CRABAGENT_STATE_DIR) : null;
  return {
    env: { SANDCRAB_AGENT_SESSIONS_DIR: join(own, "sessions"), ...(stateRoot ? { SANDCRAB_HOME: stateRoot } : {}) },
    args: [],
    make: req.stateDir ? [own] : [],
    perRun: [...(req.stateDir ? [] : [own]), ...(stateRoot ? [stateRoot] : [])],
  };
}

/**
 * Where the skills folders live in the space's state folder: not under `crabagent`, which the run
 * may write (crabagent makes its sessions folder there), so no run can change a skill.
 */
export const CRABAGENT_SKILLS_STATE_DIR = "crabagent-skills";

/**
 * How crabagent gets the agent's skills: the staged folder and an index in its instructions
 * (`index`). crabagent's own loading is off (`CRABAGENT_HOST_OWNED`).
 */
export const CRABAGENT_SKILLS = { skills: "index", skillsStateDir: CRABAGENT_SKILLS_STATE_DIR } as const;

/**
 * `SANDCRAB_AGENT_HOST_OWNED`: the features polvo provides in crabagent's place. `skills`, because
 * polvo indexes the staged skills (`CRABAGENT_SKILLS`); without it crabagent would load the same
 * folder's `.agents/skills` itself and the agent would see every skill twice. Set for every run,
 * a summary or untrusted one too: those get no skills from polvo and must not pick up a checkout's.
 */
export const CRABAGENT_HOST_OWNED = "skills";

/** The run's skills folder (`acpSkillsRoot`), or null: none for a summary or untrusted run. */
export const crabagentSkillsRoot = (req: RunRequest): string | null =>
  acpSkillsRoot(req, { id: CRABAGENT_HARNESS_ID, ...CRABAGENT_SKILLS });

/** The git mirrors: session folders the sandbox may read and never write. */
const readOnlyDirs = (req: RunRequest): string[] => [...new Set(req.mirrorDirs ?? [])];

/** What crabagent's file tools may not write: the mirrors, then the skills folder (listed even when `crabagentAllowedRoots` cannot carry them). */
const readOnlyDirectories = (req: RunRequest): string[] => {
  const skills = crabagentSkillsRoot(req);
  return [...new Set([...readOnlyDirs(req), ...(skills ? [skills] : [])])];
};

/** What the sandbox needs besides the workdir and the extra folders: memory, then the mirrors. */
export function crabagentSessionDirs(req: RunRequest): string[] {
  const memory = [req.memoryDir, req.knowledgeDir].filter((d): d is string => typeof d === "string" && d.length > 0);
  return [...memory, ...readOnlyDirs(req)];
}

/**
 * `SANDCRAB_AGENT_ALLOWED_ROOTS`: every folder the session is given, so crabagent itself refuses any
 * other (`directory_not_allowed`), whatever a later request asks for. Null when a path cannot be
 * written in a `:`-separated list or is not absolute: then the variable stays unset, and the
 * session's own list is the bound as before. The skills folder (`crabagentSkillsRoot`) is one.
 */
export function crabagentAllowedRoots(req: RunRequest): string | null {
  const skills = crabagentSkillsRoot(req);
  const roots = [...new Set([req.workdir, ...(req.extraDirs ?? []), ...crabagentSessionDirs(req), ...(skills ? [skills] : [])])];
  return roots.every((r) => isAbsolute(r) && !r.includes(":")) ? roots.join(":") : null;
}

const sandcrabOf = (value: Record<string, unknown>): Record<string, unknown> =>
  isRecord(value._meta) && isRecord(value._meta.sandcrab) ? value._meta.sandcrab : {};

/** The counts of a compaction in crabagent's shape (`tokensBefore`, `tokensAfter`); crabagent counts the size after itself. */
function crabagentCounts(c: Record<string, unknown>): Omit<AcpCompaction, "trigger"> {
  const pre = tokenCount(c.tokensBefore);
  const post = tokenCount(c.tokensAfter);
  return { ...(pre !== null ? { preTokens: pre } : {}), ...(post !== null ? { postTokens: post, postTokensEstimated: true } : {}) };
}

/** A compaction crabagent reports in a `usage_update` (`reason`: `auto`, `manual` or `overflow`). */
export function crabagentCompaction(update: Record<string, unknown>): AcpCompaction | null {
  const c = sandcrabOf(update).compaction;
  if (!isRecord(c)) return null;
  return { trigger: c.reason === "manual" ? "manual" : "auto", ...crabagentCounts(c) };
}

/** The counts a `compaction_update` carries in `_meta.sandcrab` (`tokensBefore`, `tokensAfter`); null when it has none. */
export function crabagentCompactionCounts(update: Record<string, unknown>): Omit<AcpCompaction, "trigger"> | null {
  const counts = crabagentCounts(sandcrabOf(update));
  return Object.keys(counts).length > 0 ? counts : null;
}

/** A `failed` `compaction_update` that only says the conversation was too short to compact (`/compact`). */
export function crabagentNothingToCompact(update: Record<string, unknown>): boolean {
  return sandcrabOf(update).nothingToCompact === true;
}

export const STOPPED_AT_REQUESTS = "crabagent stopped this turn at its limit of model requests. Say continue to go on.";

/** Why crabagent ended a turn at one of its own limits (`max_turn_requests`), for the owner. */
export function crabagentStopMessage(answer: Record<string, unknown>): string | null {
  if (answer.stopReason !== "max_turn_requests") return null;
  const stop = sandcrabOf(answer).stop;
  const said = isRecord(stop) && typeof stop.message === "string" ? stop.message.trim() : "";
  if (!isRecord(stop) || !said) return STOPPED_AT_REQUESTS;
  return stop.kind === "loop_detected"
    ? `crabagent stopped this turn: the model kept repeating the same calls (${said}).`
    : `crabagent stopped this turn at a limit: ${said}`;
}

export const CONTEXT_FULL =
  "This conversation no longer fits the model's context window, and compacting it did not help. Start a new chat, or ask for less at once.";

/** crabagent's prompt errors by `data.kind` and, for a model failure, `data.class`. */
export function crabagentClassifyError(err: { code: number; message: string; data?: unknown }): AcpFailure | null {
  const data = isRecord(err.data) ? err.data : {};
  switch (data.kind) {
    case "context_limit":
      return { message: CONTEXT_FULL, retry: false };
    case "sandbox_unavailable":
      return { message: `crabagent could not start its Sandcrab sandbox: ${err.message}`, retry: true };
    case "sandbox_lost":
      return { message: `crabagent lost its Sandcrab sandbox: ${err.message}`, retry: true };
    case "model_error":
      break;
    default:
      return null;
  }
  switch (data.class) {
    case "credits":
      return { message: `The model provider says the account is out of credit: ${err.message}`, retry: false };
    case "model_unavailable":
      return { message: `The model provider does not serve this model: ${err.message}`, retry: false };
    case "invalid_request":
      return { message: `The model provider refused the request: ${err.message}`, retry: false };
    case "rate_limited":
      return { message: `The model provider is limiting requests: ${err.message}`, retry: true };
    default:
      // `auth` is ACP's "authentication required" (the base's reading); anything else as it is.
      return null;
  }
}

const sandcrabMeta = (call: ToolCallView): Record<string, unknown> => {
  const meta = call.meta?.sandcrab;
  return isRecord(meta) ? meta : {};
};

/**
 * The MCP server and tool behind a call, or null. crabagent puts both in `_meta.sandcrab` of the
 * `tool_call` and of the permission request's `toolCall`, as the host named them: `mcpServer` is
 * the `name` of the session's `mcpServers` entry and `mcpTool` the tool's name as its server
 * lists it, both verbatim. `toolName` is the model's name for it (`mcp__<server>__<tool>`, reduced
 * to `[A-Za-z0-9_-]`, cut and hashed when long), so it is never parsed.
 */
function mcpOf(call: ToolCallView): { server: string; tool: string } | null {
  const meta = sandcrabMeta(call);
  return typeof meta.mcpServer === "string" && meta.mcpServer && typeof meta.mcpTool === "string" && meta.mcpTool
    ? { server: meta.mcpServer, tool: meta.mcpTool }
    : null;
}

/** The polvo tool behind a call, or null. */
export function crabagentAppTool(call: ToolCallView): string | null {
  const mcp = mcpOf(call);
  return mcp?.server === "polvo" ? mcp.tool : null;
}

/** The Sandcrab tool's own name (`bash`, `file_edit`, ...), and the card's input under the canonical keys. */
export function crabagentDescribe(call: ToolCallView): { toolName: string; input: Record<string, unknown> } {
  const raw = call.rawInput ?? {};
  const mcp = mcpOf(call);
  if (mcp) return { toolName: `mcp.${mcp.server}.${mcp.tool}`, input: raw };
  const meta = sandcrabMeta(call);
  const toolName = typeof meta.toolName === "string" && meta.toolName ? meta.toolName : call.kind || "tool";
  const path = call.locations?.[0]?.path ?? call.diff?.path ?? (typeof raw.path === "string" ? raw.path : undefined);
  const file = path ? { file_path: path } : {};
  switch (call.kind) {
    case "execute":
      return { toolName, input: { ...raw, command: typeof raw.command === "string" ? raw.command : call.title } };
    case "edit":
    case "delete":
    case "move":
    case "read":
      return { toolName, input: file };
    default:
      return { toolName, input: raw };
  }
}

/**
 * The run's own cost: `_meta.sandcrab.runCostUsd`, the cost since this process started (one
 * process per run). `cost.amount` is the whole session's, earlier runs included, and the engine
 * adds a run's cost to what it already has.
 */
export function crabagentCost(update: Record<string, unknown>): number | null {
  const meta = isRecord(update._meta) && isRecord(update._meta.sandcrab) ? update._meta.sandcrab : {};
  return typeof meta.runCostUsd === "number" && Number.isFinite(meta.runCostUsd) ? meta.runCostUsd : null;
}

const tokenCount = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

/**
 * The run's tokens from crabagent's `session/prompt` answer (`usage_json`): `inputTokens` are the
 * uncached prompt tokens, and the cache reads and writes (`cachedReadTokens`,
 * `cachedWriteTokens`) are counted apart. Input is all three: every token the model read. The
 * cache reads and writes go with it as such, for their own prices (#359). Null without the plain
 * counts.
 */
export function crabagentUsage(
  usage: Record<string, unknown>,
): { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number } | null {
  const input = tokenCount(usage.inputTokens);
  const output = tokenCount(usage.outputTokens);
  if (input === null || output === null) return null;
  const read = tokenCount(usage.cachedReadTokens);
  const write = tokenCount(usage.cachedWriteTokens);
  return {
    inputTokens: input + (read ?? 0) + (write ?? 0),
    outputTokens: output,
    ...(read !== null ? { cacheReadTokens: read } : {}),
    ...(write !== null ? { cacheWriteTokens: write } : {}),
  };
}

/** Compaction only updates the context window. Older agents report just the combined count. */
export function crabagentRequestUsage(update: Record<string, unknown>): ReturnType<typeof crabagentUsage> {
  const meta = sandcrabOf(update);
  if (meta.compaction !== undefined) return null;
  if (isRecord(meta.usage)) {
    const split = crabagentUsage(meta.usage);
    if (split) return split;
  }
  const used = tokenCount(update.used);
  return used === null ? null : { inputTokens: used, outputTokens: 0 };
}

/** Loopback (the model proxy, polvo's MCP server) never goes through the egress proxy. */
const NO_PROXY = "127.0.0.1,localhost";

/**
 * A run through the model proxy: its URL and the per-run token in the key's place, never the key.
 * Anthropic's base URL is `ANTHROPIC_BASE_URL` (crabagent's own reading for that provider); the
 * others' is `SANDCRAB_AGENT_BASE_URL`. Null: the provider has no route.
 */
export function crabagentProxyEnv(
  o: Pick<CrabagentProfileOptions, "provider" | "baseUrl">,
  proxy: { url: string; token: string },
): Record<string, string> | null {
  const up = crabagentRouteOf(o);
  if (!up) return null;
  const url = `${proxy.url.replace(/\/+$/, "")}${up.proxyPath}`;
  const baseVar = o.provider === "anthropic" ? "ANTHROPIC_BASE_URL" : "SANDCRAB_AGENT_BASE_URL";
  return { [baseVar]: url, [CRABAGENT_KEY_ENV[o.provider]]: proxy.token, NO_PROXY, no_proxy: NO_PROXY };
}

/** S-01: what the model proxy adds host-side for the key: the provider's upstream, header and route. */
export function crabagentUpstreamAuth(o: Pick<CrabagentProfileOptions, "provider" | "baseUrl">, auth: AcpAuth): UpstreamAuth | null {
  const up = crabagentRouteOf(o);
  if (!up || auth.kind !== "secret" || !auth.value) return null;
  return { baseUrl: up.baseUrl, headers: up.headers(auth.value), routes: [...up.routes] };
}

/** `--host-sandbox` refuses `--template`, `--network`, `--env` and a backend: none is passed with it. */
function argvOf(o: CrabagentProfileOptions, bin: string): string[] {
  if (!isOwnSandbox(o.backend)) return [bin, "acp", "--host-sandbox"];
  return [
    bin,
    "--template",
    o.template,
    // Without it a run finds no template: its cwd is the checkout, not Sandcrab's repository.
    ...(o.templatesDir ? ["--templates-dir", o.templatesDir] : []),
    "acp",
  ];
}

/** crabagent's own sandbox's variables. None for `polvo`: its state root is the run's own (`crabagentHomes`). */
function sandcrabEnv(o: CrabagentProfileOptions): Record<string, string> {
  if (!o.backend || !isOwnSandbox(o.backend)) return {};
  return {
    SANDCRAB_BACKEND: o.backend,
    ...(o.sandcrabHome ? { SANDCRAB_HOME: o.sandcrabHome } : {}),
    ...(o.crabd ? { SANDCRAB_CRABD: o.crabd } : {}),
  };
}

/**
 * `SANDCRAB_HOST_PROXY_KEY_VARS` (sandcrab#103, #506): in `--host-sandbox` mode crabagent scrubs
 * every provider key variable from its commands, unless the host lists the ones that hold a scoped
 * proxy token. Only the key variables of the run's credential proxy grants are listed: a variable
 * of the run's env that holds exactly a host-issued `polvo-cred-` token (`grantRunCredentials`),
 * never one that merely is set, so a real key left in an environment stays scrubbed. The active
 * provider's variable (the model proxy's token, `reservedEnv`) is never listed.
 */
export function crabagentProxyKeyVars(o: Pick<CrabagentProfileOptions, "provider">, env: Readonly<Record<string, string>>): string[] {
  const own = CRABAGENT_KEY_ENV[o.provider];
  const vars = Object.values(CREDENTIAL_PROXY_SPECS).map((s) => s.apiKeyVar);
  return [...new Set(vars)].filter((v) => v !== own && isCredentialProxyToken(env[v])).sort();
}

/**
 * The providers polvo runs on crab's `openai-compatible` client with a fixed address. SubQ: polvo
 * keeps its own preset. `opencode` is the OpenCode Console (pay as you go): crab 0.5.0 reads
 * `--provider opencode` as `opencode-go`, the subscription, and its docs name this client and
 * address for the Console.
 */
const ON_COMPATIBLE_CLIENT: ReadonlySet<CrabagentProvider> = new Set(["subq", "opencode"]);

/** The client crab runs, and its base URL when the model proxy does not give one. */
function modelClientEnv(o: CrabagentProfileOptions, proxied: boolean): Record<string, string> {
  const route = crabagentRouteOf(o);
  const compatible = ON_COMPATIBLE_CLIENT.has(o.provider);
  const provider = compatible ? "openai-compatible" : o.provider;
  const baseUrl = route ? (compatible && !proxied ? route.defaultBaseUrl : null) : o.baseUrl;
  return { SANDCRAB_AGENT_PROVIDER: provider, ...(baseUrl ? { SANDCRAB_AGENT_BASE_URL: baseUrl } : {}) };
}

/**
 * The window and the compaction target of a run (#644). The window: the model's own, else the
 * plugin's. The target: the agent's (`req.compactAtPct`, when a whole percent from 1 to 100), else
 * the model's, else the plugin's, else crabagent's own default, passed all the same so the figure
 * polvo shows is the one crabagent uses.
 */
export function crabagentContextEnv(
  o: Pick<CrabagentProfileOptions, "models" | "contextWindow" | "compactAt">,
  model: string | null,
  agentTarget: number | undefined,
): Record<string, string> {
  const m = model ? o.models.find((x) => x.id === model) : undefined;
  const window = m?.contextWindowTokens ?? o.contextWindow ?? null;
  const target = compactAtPct(agentTarget) ?? m?.compactAtPct ?? o.compactAt ?? CRABAGENT_DEFAULT_COMPACT_AT;
  return {
    ...(window ? { [CRABAGENT_CONTEXT_WINDOW_ENV]: String(window) } : {}),
    [CRABAGENT_COMPACT_AT_ENV]: String(target),
  };
}

function launch(o: CrabagentProfileOptions, i: LaunchInput): { argv: string[]; env: Record<string, string> } {
  const { req, bins } = i;
  // Refused here, before anything starts: crabagent would exit with its own error, and polvo
  // never chooses a backend for the owner.
  if (!o.backend) throw new AcpError("refused_run", NO_BACKEND);
  if (o.provider === "openai-compatible" && !o.baseUrl) throw new AcpError("refused_run", NO_BASE_URL);
  const model = req.model ?? o.models[0]?.id ?? null;
  // Anthropic has crabagent's own default; every other provider needs a model.
  if (!model && o.provider !== "anthropic") throw new AcpError("refused_run", NO_MODEL);
  const roots = crabagentAllowedRoots(req);
  // Only polvo's isolation: crabagent's own sandbox passes its commands nothing (`--env` never given).
  const proxyKeys = o.backend === "polvo" ? crabagentProxyKeyVars(o, req.env) : [];
  return {
    argv: argvOf(o, bins[CRABAGENT_BIN] ?? CRAB_COMMAND),
    env: {
      ...modelClientEnv(o, req.modelProxy != null),
      ...(model ? { SANDCRAB_AGENT_MODEL: model } : {}),
      ...sandcrabEnv(o),
      ...(proxyKeys.length > 0 ? { SANDCRAB_HOST_PROXY_KEY_VARS: proxyKeys.join(",") } : {}),
      // The mode a session starts in; hardening sets it again and checks the report.
      SANDCRAB_AGENT_ACP_MODE: CRABAGENT_MODES.read,
      SANDCRAB_AGENT_PERMISSION_TIMEOUT_SECS: String(CRABAGENT_PERMISSION_TIMEOUT_SECS),
      SANDCRAB_AGENT_MCP_CALL_TIMEOUT_SECS: String(CRABAGENT_MCP_CALL_TIMEOUT_SECS),
      ...(roots ? { SANDCRAB_AGENT_ALLOWED_ROOTS: roots } : {}),
      ...crabagentContextEnv(o, model, req.compactAtPct),
      ...(o.maxTurns ? { [CRABAGENT_MAX_TURNS_ENV]: String(o.maxTurns) } : {}),
      SANDCRAB_AGENT_HOST_OWNED: CRABAGENT_HOST_OWNED,
    },
  };
}

/**
 * A run this backend must not take (`runRefusal`): `polvo` needs a run user, the only OS wall its
 * tools have; then, for every backend, the key rule (`crabagentKeyRefusal`).
 */
export function crabagentRunRefusal(o: CrabagentProfileOptions, req: RunRequest): string | null {
  // Without a backend the launch says to choose one.
  if (!o.backend) return null;
  if (o.backend === "polvo" && !req.runAs) return NO_RUN_USER;
  return crabagentKeyRefusal(o, { ownSandbox: isOwnSandbox(o.backend), proxied: req.modelProxy != null });
}

/**
 * The variables a run's credential proxy keys may not use (`Harness.reservedEnv`, #394). `polvo`:
 * the active provider's key variable, which crabagent reads for its own model calls (the model
 * proxy's token). Its own sandbox: every credential proxy variable, since its commands run in the
 * sandbox, where the host's loopback proxy is not.
 */
export function crabagentReservedEnv(backend: CrabagentBackend | null, provider: CrabagentProvider): string[] {
  if (backend === "polvo") return [CRABAGENT_KEY_ENV[provider]];
  const proxied = Object.values(CREDENTIAL_PROXY_SPECS).flatMap((s) => [...s.baseUrlVars, s.apiKeyVar]);
  return [...new Set([CRABAGENT_KEY_ENV[provider], ...proxied])];
}

export function crabagentProfile(o: CrabagentProfileOptions): AcpProfile {
  const routed = crabagentRouteOf(o) !== null;
  const own = isOwnSandbox(o.backend);
  return {
    id: CRABAGENT_HARNESS_ID,
    name: "crabagent",
    modelHosts: modelHostsOf(o),
    reservedEnv: crabagentReservedEnv(o.backend, o.provider),
    capabilities: capabilitiesOf(o.provider),
    models: o.models.length > 0 ? o.models.map((m) => ({ ...m })) : CRABAGENT_PROVIDER_MODELS[o.provider].map((m) => ({ ...m })),
    probeBin: CRABAGENT_BIN,
    launch: (i) => launch(o, i),
    homes: (req) => crabagentHomes(req, o.backend),
    // crabagent's own sandbox: on the host, as the run user, its tools in the sandbox it makes.
    // `polvo`: on the run launcher, inside polvo's isolation, as every other agent CLI (top of
    // this file).
    ...(own ? { placement: "host" as const } : {}),
    sessionDirs: crabagentSessionDirs,
    // For runs only: the health check opens no session that runs a tool.
    runRefusal: (req) => crabagentRunRefusal(o, req),
    // `polvo` serves a computer run (top of this file): crabagent from the harness root, no host
    // tool. crabagent's own sandbox does not: its commands would run there, not on the computer.
    ...(o.backend === "polvo" ? { computer: { hostBins: [] } } : {}),
    modes: { ...CRABAGENT_MODES },
    forbiddenModes: [...CRABAGENT_FORBIDDEN_MODES],
    // crabagent sends `current_mode_update` after every `session/set_mode`, changed or not.
    modeReport: "always",
    modelOptions: () => [],
    sessionMeta: ({ req }) => {
      const readOnly = readOnlyDirectories(req);
      return readOnly.length > 0 ? { sandcrab: { readOnlyDirectories: readOnly } } : undefined;
    },
    persona: "std",
    ...CRABAGENT_SKILLS,
    mcpServer: (mcp) => ({
      type: "http",
      name: mcp.name,
      url: mcp.url,
      headers: [{ name: "Authorization", value: `Bearer ${mcp.token}` }],
    }),
    appTool: crabagentAppTool,
    describe: crabagentDescribe,
    usage: crabagentUsage,
    requestUsage: crabagentRequestUsage,
    ...(costReported(o.provider) ? { cost: crabagentCost } : {}),
    compaction: crabagentCompaction,
    compactionCounts: crabagentCompactionCounts,
    compactionNothingToCompact: crabagentNothingToCompact,
    stopMessage: crabagentStopMessage,
    classifyError: crabagentClassifyError,
    // crabagent reads AGENTS.md and CLAUDE.md of the session's folders as instructions and
    // nothing that starts a program; nothing is stripped.
    controlFiles: [],
    auth: {
      // `polvo`: never the key, even in the health check's environment (PROBE_KEY there); a run
      // gets the proxy's token (`proxyEnv`) or is refused.
      env: (a): Record<string, string> =>
        a.kind === "secret" ? { [CRABAGENT_KEY_ENV[o.provider]]: own ? a.value : PROBE_KEY } : {},
      metered: (a) => a.kind === "secret",
      notSignedIn: NOT_SIGNED_IN,
    },
    // Every provider with a fixed address goes through the model proxy: the key stays host-side.
    // `openai-compatible` and a preset on another base URL carry the key in the process's
    // environment, and only in crabagent's own sandbox (README, "The key").
    ...(routed
      ? {
          proxyEnv: (proxy: { url: string; token: string }) => crabagentProxyEnv(o, proxy) ?? {},
          upstreamAuth: (auth: AcpAuth) => crabagentUpstreamAuth(o, auth),
        }
      : {}),
  };
}
