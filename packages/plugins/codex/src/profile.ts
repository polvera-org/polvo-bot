// The Codex profile (design §2.1, as spike 3 corrected it): the pinned `@agentclientprotocol/codex-acp`
// adapter, launched as `node <entry>`, driving the Codex CLI it bundles. A profile is data and pure
// functions: it never spawns and never reads the disk. `@polvo/acp` makes the homes and builds the
// launch from what it returns.
//
// Per run (spike 3, X1):
// - HOME is a fresh empty folder in the run's folder: Codex writes nothing there.
// - CODEX_HOME is the space's `<stateDir>/codex/home`, kept across runs (sessions, sqlite state,
//   logs: resume needs it). It is secret: its log database holds token-shaped strings.
// - `CODEX_HOME/auth.json` is a link to the one sign-in file the run was lent, never a copy (Codex
//   refreshes a ChatGPT login and rewrites it through the link): the space's ChatGPT login that
//   polvo's sign-in stored (login.ts), or the developer's own. With an API key it points into the
//   run's folder, so the key Codex writes there goes with the run.
// - Codex's own sandbox (bwrap) needs user namespaces a run user does not get, so Codex always runs
//   in `read-only`: every write and every command arrives as a request the host answers. Never
//   `agent`, `agent-full-access` or `workspace-write`.
//
// A computer run (`req.computer.box`, only for a run the engine's gate let work without asking) keeps the
// engine's env as it is: HOME is the computer's (tool homes, `~/.gitconfig`), PATH the engine's
// (the gh shim first), and CODEX_HOME stays the separate state folder above, so a `~/.codex` in
// the computer's HOME is never read. `CODEX_COMPUTER_CONFIG` pins Codex's command environment:
// every variable of the run (broker, proxy, git) reaches `git` and `gh`, never the API key.
// Every run (`CODEX_BASE_CONFIG`): no login shell, so the image's /etc/profile cannot put its own
// PATH in front of the shims; Codex's bundled skills off; the sandbox note.
//
// The launch is a small `/bin/sh` step, run as the run user before it execs the adapter: it removes
// what in CODEX_HOME can start programs or steer the agent (a run's shell command can write there,
// and the next run would load it without asking), and links the sign-in. The script is a constant;
// the paths travel as arguments.
import { delimiter, join } from "node:path";

import { isRecord } from "@polvo/base";
import { acpComputerRun, type AcpAuth, type AcpHomes, type AcpProfile, type LaunchInput, type ToolCallView } from "@polvo/acp";
import type { HarnessCapabilities, RunRequest } from "@polvo/kernel";

import { CODEX_HOME_STATE, CODEX_LOGIN_DIR, CODEX_LOGIN_STORE } from "./login.js";
import { CODEX_MODELS } from "./models.js";
import { CODEX_RECIPE_ID } from "./pin.js";

export const CODEX_HARNESS_ID = "codex";
/** `bins` keys: the adapter's entry (the recipe id) and node. */
export const CODEX_ADAPTER_BIN = CODEX_RECIPE_ID;
export const NODE_BIN = "node";

/** Both run kinds use `read-only`: polvo's read/edit is enforced by the host's answers. */
export const CODEX_MODES = { read: "read-only", edit: "read-only" } as const;
/** `agent` lets a model approve; the other two need the sandbox, or none at all. */
export const CODEX_FORBIDDEN_MODES = ["agent", "agent-full-access", "workspace-write"];

/**
 * Spike 3 (C4), ChatGPT login: chatgpt.com and the oaiusercontent.com hosts in a turn,
 * auth.openai.com for a token refresh (read, not seen). api.openai.com: the API-key route, read
 * only (O-4 is open for it).
 */
export const CODEX_MODEL_HOSTS = ["chatgpt.com", "*.oaiusercontent.com", "auth.openai.com", "api.openai.com"];

/**
 * Spike 3 (C5): a held permission waited 360 s and a 200 s MCP tool finished, with no limit hit.
 * The real limit is higher and unknown; this stays under what was seen.
 */
export const CODEX_TOOL_CALL_HOLD_MS = 180_000;

export const CODEX_CAPABILITIES: HarnessCapabilities = {
  resume: true,
  tools: true,
  cost: "none",
  usage: true,
  textDeltas: true,
  images: false,
  hardBudget: false,
  toolCallHoldMs: CODEX_TOOL_CALL_HOLD_MS,
  contextUsage: true,
  // `compaction_update` from the adapter (`@polvo/acp` declares the client capability), and a
  // bare `/compact` prompt makes the adapter start a compaction (`thread/compact/start`).
  compaction: "self",
  manualCompact: true,
  // Codex asks through the ACP bridge (`RunPermissions`), never the MCP `permission` tool.
  permissionPrompt: false,
  hostPrompts: true,
  extraDirs: true,
  // On the space's own sign-in only (`Harness.ownLoginAutonomy`): no model proxy.
  autonomy: true,
};

/** Where the API-key sign-in is read from (the adapter checks `CODEX_API_KEY`, then `OPENAI_API_KEY`). */
export const CODEX_API_KEY_ENV = "CODEX_API_KEY";
/**
 * The adapter logs in with the env's key when a session finds no login. No secret in it: the
 * adapter logs this variable at startup.
 */
export const API_KEY_AUTH_REQUEST = JSON.stringify({ methodId: "api-key" });

export const NOT_SIGNED_IN =
  "Codex is not signed in. Sign in with ChatGPT or paste an OpenAI API key on the Codex plugin page. In development, sign in on this computer with `codex login`.";

/**
 * What in CODEX_HOME is removed before each run: user config (MCP servers, hooks, `notify`,
 * providers, permission profiles), its dotenv, instructions, exec-policy rules, plugins, skills,
 * prompts, and the old sign-in link. Codex recreates what it needs (its own skills and plugins).
 */
export const CODEX_HOME_CONTROL = [
  "config.toml",
  "managed_config.toml",
  ".env",
  "AGENTS.md",
  "AGENTS.override.md",
  "instructions.md",
  "hooks.json",
  "hooks",
  "rules",
  "plugins",
  "skills",
  "prompts",
  "auth.json",
];

/**
 * Said to the model (`developer_instructions`; the adapter puts polvo's own instructions after
 * it). Codex's sandbox cannot start under polvo, so a command tried in it first fails ("bwrap:
 * loopback: Failed RTM_NEWADDR"), runs again escalated, and the model reports the failure; a
 * standard run hits the same double attempt (probed). Asked to escalate from the first attempt, it
 * did (PATH probe below, one run, a prompt that did not ask for it): one request to the host per
 * command, without the failed try. Text only: a model that ignores it falls back to the failed try
 * and the escalation, never to a command the host is not asked about.
 */
export const CODEX_SANDBOX_NOTE =
  "Codex's own sandbox cannot start on this computer. Request escalated permissions (run outside the sandbox) for every shell command, from its first attempt: the host is asked for each one.";

/**
 * `CODEX_CONFIG` for every run. No secret in it.
 *
 * `skills.bundled.enabled: false` hides Codex's bundled skills (`imagegen`, `openai-docs`,
 * `skill-creator`, `skill-installer`) from the model's skill list (probed on adapter 2.12.0 /
 * Codex 0.171.0, 2026-11-26); the agent's own skills come through the session folder.
 *
 * `allow_login_shell: false` and `features.shell_snapshot: false` keep the launch's PATH. PATH
 * probe (adapter 2.12.0, Codex 0.171.0, 2026-11-26; a `.profile` that resets PATH as Debian's
 * /etc/profile does in the image, a fake `gh` first on the adapter's PATH): by default a command
 * runs in a login shell and sources a snapshot Codex took of a login shell at session start, both
 * with the profile's PATH, so `gh` was not the shim (in the image: "gh: command not found").
 * Snapshot off alone: still the profile's PATH. Login shell off: the adapter's PATH, after only
 * Codex's own helper folders (`rg`, `apply_patch`, its sandbox helper), so `gh` is the shim.
 * Snapshot off as well, so no login shell runs at session start either. A standard run hit the
 * same login shell (probed), so it is off there too.
 */
export const CODEX_BASE_CONFIG = {
  skills: { bundled: { enabled: false } },
  allow_login_shell: false,
  features: { shell_snapshot: false },
  developer_instructions: CODEX_SANDBOX_NOTE,
};

/**
 * `CODEX_CONFIG` for a computer run: the base, plus `shell_environment_policy`. Commands get the
 * run's whole environment (the broker's, proxy and git variables included, whatever their names),
 * except the API key. Probed on adapter 2.12.0 (2026-11-26, names only): without it an escalated
 * command already saw `*_TOKEN*`, `*_KEY*` and `*_SECRET*` names; with it the same, and `exclude`
 * dropped a name. Pinned so a Codex default that starts filtering cannot cut the computer's
 * variables. A standard run keeps Codex's default.
 */
export const CODEX_COMPUTER_CONFIG = {
  ...CODEX_BASE_CONFIG,
  shell_environment_policy: {
    inherit: "all",
    ignore_default_excludes: true,
    exclude: [CODEX_API_KEY_ENV, "OPENAI_API_KEY"],
  },
};

/** The start of the launch's stderr line when the space's sign-in cannot be read in the run. */
export const SIGN_IN_UNREADABLE = "codex-launch: sign-in not readable:";
/** The launch's stderr line when the run can read the space's sign-in. */
export const SIGN_IN_READABLE = "codex-launch: sign-in readable";

/**
 * The run's sentence when Codex refused a stored sign-in the run could read: expired, revoked, or
 * its refresh token already used (real Codex 0.171.0 answers that with -32000 too, #389).
 */
export const SIGN_IN_REFUSED =
  "Codex no longer accepts this space's ChatGPT sign-in: it has expired or was refused. Sign in again with ChatGPT on the Codex plugin page.";

/**
 * `/bin/sh -c LAUNCH_SCRIPT codex-launch <sign-in file> <kind> <node> <adapter>`, as the run user.
 * `kind` `space`: the file is the space's stored login, which must be there. When the run's user
 * cannot read it where the run is (a sandbox sees its own mounts, as its own uid and gid only),
 * Codex would answer "not signed in" and log nothing (real Codex 0.171.0, #389). So the launch
 * says on stderr, in one line, what it saw: the file, the uid and gid it runs as, and the numeric
 * owner and mode of the file and the two folders above it (no content). When it can read it, it
 * says that too (`SIGN_IN_READABLE`): a "not signed in" then means Codex refused the login. The run
 * goes on as before.
 */
export const LAUNCH_SCRIPT = [
  "set -e",
  'h="${CODEX_HOME:?}"',
  `rm -rf -- ${CODEX_HOME_CONTROL.map((f) => `"$h/${f}"`).join(" ")}`,
  'if [ "$2" = space ] && [ ! -r "$1" ]; then',
  '  d=$(dirname -- "$1")',
  `  printf '%s %s as %s:%s (groups %s); %s\\n' '${SIGN_IN_UNREADABLE}' "$1" "$(id -u)" "$(id -g)" "$(id -G)" "$(ls -lnd -- "$(dirname -- "$d")" "$d" "$1" 2>&1 | tr '\\n' ';')" >&2`,
  'elif [ "$2" = space ]; then',
  `  printf '%s\\n' '${SIGN_IN_READABLE}' >&2`,
  "fi",
  'ln -sfn -- "$1" "$h/auth.json"',
  "shift 2",
  'exec "$@"',
].join("\n");

/**
 * The run's sentence for the launch's line: what the run saw (`SIGN_IN_UNREADABLE`), or a stored
 * sign-in Codex refused though the run could read it (`SIGN_IN_READABLE`); null when it wrote none.
 */
export function codexSignInProblem(stderr: string): string | null {
  const lines = stderr.split("\n");
  const line = lines.findLast((l) => l.startsWith(SIGN_IN_UNREADABLE));
  if (!line) return lines.includes(SIGN_IN_READABLE) ? SIGN_IN_REFUSED : null;
  const seen = line.slice(SIGN_IN_UNREADABLE.length).trim().replace(/;$/, "");
  // The advice first: the run's card is cut to a length, the server log keeps the whole line.
  // The run's user cannot tell a file never stored from one its sandbox hides (`-r` and `-e` both
  // fail on an unsearchable folder), so the sentence covers both, not signed in first.
  return `Codex found no ChatGPT sign-in it could read for this space in the run, so it reported not signed in. If nobody has signed in here, sign in with ChatGPT or paste an OpenAI API key on the Codex plugin page. If the page already says signed in, the sign-in file's owner or mode does not match the space's run user. The run saw: ${seen}.`;
}

export interface CodexProfileOptions {
  /** Directories of node, npm/pnpm and git, put first on the run's PATH. */
  buildPath: string[];
}

/** `buildPath` first, then the run's own PATH; duplicates and empty entries dropped. */
function runPath(buildPath: string[], own: string | undefined): string | undefined {
  if (buildPath.length === 0) return own;
  return [...new Set([...buildPath, ...(own ? own.split(delimiter) : [])].filter(Boolean))].join(delimiter);
}

/**
 * The run's folders (see the top of this file). Without `stateDir` nothing survives the run. A
 * computer run keeps its HOME.
 */
export function codexHomes(req: RunRequest): AcpHomes {
  const computer = acpComputerRun(req);
  const home = join(req.runDir, "codex-user");
  const login = join(req.runDir, "codex-login");
  const codexHome = req.stateDir ? join(req.stateDir, CODEX_HOME_STATE) : join(req.runDir, "codex-home");
  return {
    env: computer ? { CODEX_HOME: codexHome } : { HOME: home, CODEX_HOME: codexHome },
    args: [],
    // The store folder of the space's sign-in, the run's group's to write (made 2770, polvo's, each
    // run): Codex 0.171.0 saves a refreshed login with a temp file beside the link's target and
    // renames it over the target, and keeps its lock file there. In a folder the run cannot write
    // the save failed after the token service had already rotated the refresh token, so the
    // stored login was dead from then on (#389, reproduced with the real Codex). Every run, for
    // every sign-in kind: a later sign-in leaves it 2750 again, and an older install made it so.
    make: req.stateDir ? [codexHome, join(req.stateDir, CODEX_LOGIN_DIR)] : [],
    perRun: [...(computer ? [] : [home]), login, ...(req.stateDir ? [] : [codexHome])],
  };
}

/**
 * The file `CODEX_HOME/auth.json` links to: the developer's own `~/.codex/auth.json` (`login`);
 * the space's ChatGPT login polvo's sign-in stored (`space`, `<stateDir>/codex/login/auth.json`,
 * absent until the owner signs in, and then Codex answers "not signed in"); else a file in the
 * run's folder that the API-key login writes, or that stays absent with no sign-in.
 */
export function signInFile(req: RunRequest, auth: AcpAuth): string {
  if (auth.kind === "login") return join(auth.home, ".codex", "auth.json");
  if (auth.kind === "space" && req.stateDir) return join(req.stateDir, CODEX_LOGIN_STORE);
  return join(req.runDir, "codex-login", "auth.json");
}

const MCP_TITLE = /^mcp\.([^.]+)\.(.+)$/;

/** The MCP server and tool of a call Codex marked as an MCP call, or null (spike 2, 3: C5). */
function mcpOf(call: ToolCallView): { server: string; tool: string } | null {
  const meta = call.meta ?? {};
  if (meta.is_mcp_tool_call !== true && meta.is_mcp_tool_approval !== true) return null;
  const input = call.rawInput ?? {};
  if (typeof input.server === "string" && typeof input.tool === "string" && input.tool)
    return { server: input.server, tool: input.tool };
  const m = MCP_TITLE.exec(call.title);
  return m ? { server: m[1]!, tool: m[2]! } : null;
}

/**
 * The polvo tool behind a call (`mcp.polvo.<tool>`), or null. Codex's approval request carries only
 * the call id, so this reads the view the base merged from the earlier `tool_call`.
 */
export function codexAppTool(call: ToolCallView): string | null {
  const mcp = mcpOf(call);
  return mcp?.server === "polvo" ? mcp.tool : null;
}

/** A command as one string: Codex sends a string; an argv list is joined. */
function commandOf(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v.join(" ");
  return null;
}

function stringField(o: Record<string, unknown>, key: string): Record<string, string> {
  const v = o[key];
  return typeof v === "string" ? { [key]: v } : {};
}

/** A stable tool name by kind, and the card's input under the canonical keys. */
export function codexDescribe(call: ToolCallView): { toolName: string; input: Record<string, unknown> } {
  const raw = call.rawInput ?? {};
  const mcp = mcpOf(call);
  if (mcp) return { toolName: `mcp.${mcp.server}.${mcp.tool}`, input: isRecord(raw.arguments) ? raw.arguments : {} };
  const path = call.locations?.[0]?.path ?? call.diff?.path;
  const file = path ? { file_path: path } : {};
  switch (call.kind) {
    case "execute":
      return { toolName: "shell", input: { command: commandOf(raw.command) ?? call.title } };
    case "edit":
    case "delete":
    case "move":
      return { toolName: "edit", input: file };
    case "read":
      return { toolName: "read", input: file };
    case "search":
      return { toolName: "search", input: stringField(raw, "query") };
    case "fetch":
      return { toolName: "fetch", input: stringField(raw, "url") };
    default:
      return { toolName: call.kind || "tool", input: raw };
  }
}

/** Lines the adapter or Codex writes into the agent's text that are not the model's. */
const NOISE = /^Warning: (This session was recorded with model|Falling back from WebSockets to HTTPS transport)/;

function launch(o: CodexProfileOptions, i: LaunchInput): { argv: string[]; env: Record<string, string> } {
  const { req, bins } = i;
  const computer = acpComputerRun(req);
  // A computer run's PATH is the engine's, unchanged: the agent's shims first (design 3.3).
  const path = computer ? req.env.PATH : runPath(o.buildPath, req.env.PATH);
  return {
    argv: [
      "/bin/sh",
      "-c",
      LAUNCH_SCRIPT,
      "codex-launch",
      signInFile(req, i.auth),
      i.auth.kind === "space" && req.stateDir ? "space" : "-",
      bins[NODE_BIN] ?? NODE_BIN,
      bins[CODEX_ADAPTER_BIN] ?? CODEX_ADAPTER_BIN,
    ],
    env: {
      ...(path !== undefined && path !== req.env.PATH ? { PATH: path } : {}),
      // The mode a new or loaded session starts in (spike 2: load resets to it); set again after.
      INITIAL_AGENT_MODE: CODEX_MODES.read,
      CODEX_CONFIG: JSON.stringify(computer ? CODEX_COMPUTER_CONFIG : CODEX_BASE_CONFIG),
    },
  };
}

/** The OpenAI variables Codex keeps to itself (`Harness.reservedEnv`). */
export const CODEX_RESERVED_ENV = ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_API_BASE"] as const;

export function codexProfile(o: CodexProfileOptions): AcpProfile {
  return {
    id: CODEX_HARNESS_ID,
    name: "Codex",
    modelHosts: [...CODEX_MODEL_HOSTS],
    // The adapter reads OPENAI_API_KEY as its sign-in, and its commands lose it
    // (`shell_environment_policy`): a granted OpenAI key is not offered to Codex runs (#394).
    reservedEnv: [...CODEX_RESERVED_ENV],
    capabilities: { ...CODEX_CAPABILITIES },
    // Its `usage_update` after a compaction is its own recount (`recompute_token_usage()`); the
    // provider's exact count comes with the next turn.
    compactionPostEstimated: true,
    models: CODEX_MODELS,
    probeBin: CODEX_ADAPTER_BIN,
    launch: (i) => launch(o, i),
    homes: codexHomes,
    // A computer run: the adapter from the harness root, node from the host's build path, the
    // launch `/bin/sh` (absolute, outside every run folder), and the engine's env unchanged.
    computer: { hostBins: [NODE_BIN] },
    modes: { ...CODEX_MODES },
    forbiddenModes: [...CODEX_FORBIDDEN_MODES],
    // The adapter (2.12.0, `updateSessionConfig`) sends `config_option_update` only when an option
    // changed, never `current_mode_update`; a session already starts in `read-only`
    // (`INITIAL_AGENT_MODE`), so `set_mode read-only` answers `{}` and nothing else (spike 2 logs
    // raw-codex-*.jsonl; a real change, `agent` → `read-only`, came as the `mode` option's update).
    modeReport: "changes",
    modelOptions: () => [],
    sessionMeta: () => undefined,
    persona: "std",
    mcpServer: (mcp) => ({
      type: "http",
      name: mcp.name,
      url: mcp.url,
      headers: [{ name: "Authorization", value: `Bearer ${mcp.token}` }],
    }),
    appTool: codexAppTool,
    describe: codexDescribe,
    // Codex sends an MCP call as kind `execute` (spike 3, C5): its row is not a terminal command.
    stepKind: (call) => (mcpOf(call) ? "other" : null),
    noise: (text) => NOISE.test(text),
    // The agent's skills: the adapter (2.12.0, `refreshSkills`) makes `<dir>/.agents/skills` of
    // every session folder a Codex skill root. Probed 2026-11-26 on Codex 0.171.0: listed, read
    // and followed, on resume too. Not `CODEX_HOME/skills`: the runs of a space share CODEX_HOME,
    // and the launch removes it each run.
    skills: "extraRoot",
    controlFiles: [".codex"],
    auth: {
      env: (a): Record<string, string> =>
        a.kind === "secret" ? { [CODEX_API_KEY_ENV]: a.value, DEFAULT_AUTH_REQUEST: API_KEY_AUTH_REQUEST } : {},
      metered: (a) => a.kind === "secret",
      notSignedIn: NOT_SIGNED_IN,
      signInProblem: codexSignInProblem,
    },
    // No model-proxy route (README, "Model proxy"): a run carries its sign-in.
  };
}
