// Antigravity (`agy acp`) as an `AcpProfile` (design §2.1, superseded where spike 3 says
// otherwise). Data and pure functions only: `@polvo/acp`'s `local.ts` does the disk work.
//
// Per run (spike 3, X1): an empty HOME and a `--gemini-dir` of the run's own, both inside the
// run's folder, so nothing from a user-level `~/.gemini` (GEMINI.md, MCP servers, skills,
// settings) reaches the agent and nothing it writes there outlives the run. Two things must
// outlive it, as links into the space's state folder (`antigravityLinks`, made by `@polvo/acp`):
// the conversations (`session/load` needs them) and the Google sign-in's token file, one real
// file so a refresh written in place lands where the next run reads it.
//
// A computer run (`req.computer.box`, only for a run the engine's gate let work without asking) keeps the
// engine's HOME (the computer's, with its tool homes) and env; `--gemini-dir` stays the run's own,
// so a `~/.gemini` there (GEMINI.md, `config/mcp_config.json`) is never read: probed on agy 1.5.17
// (2026-11-26), planted there it did nothing, planted in the `--gemini-dir` it steered the reply
// and started its MCP command. agy hands its whole env to the commands it runs (spike 3, A4).
import { join } from "node:path";

import { acpComputerRun, type AcpAuth, type AcpHomes, type AcpLink, type AcpProfile, type LaunchInput, type ToolCallView } from "@polvo/acp";
import type { HarnessCapabilities, RunRequest } from "@polvo/kernel";

import { ANTIGRAVITY_MODELS } from "./models.js";

export const ANTIGRAVITY_ID = "antigravity";
/** agy's updater is off only for exactly this value (spike 2, G3). */
export const AGY_AUTO_UPDATE_OFF = { AGY_CLI_DISABLE_AUTO_UPDATE: "true" } as const;

/**
 * Hosts a turn reached with the Google sign-in (spike 3, A4). The API-key route was not run;
 * `generativelanguage.googleapis.com` is the Gemini API's documented host. `oauth2.googleapis.com`:
 * agy refreshes an expired sign-in there when a run starts (seen live: refused, the run then
 * reads as not signed in; A4's token was fresh). `play.googleapis.com` (also tried live) is left
 * out: nothing shows a run needs it.
 */
export const ANTIGRAVITY_MODEL_HOSTS = [
  "oauth2.googleapis.com",
  "daily-cloudcode-pa.googleapis.com",
  "aicode.googleapis.com",
  "www.googleapis.com",
  "lh3.googleusercontent.com",
  "generativelanguage.googleapis.com",
];

export const ANTIGRAVITY_CAPABILITIES: HarnessCapabilities = {
  resume: true,
  tools: true,
  // No cost in `usage_update`: the engine estimates.
  cost: "none",
  usage: true,
  textDeltas: true,
  images: false,
  hardBudget: false,
  // agy gives up on an MCP call after 3 minutes (spike 3, O-5): answer with a handle well before.
  toolCallHoldMs: 110_000,
  contextUsage: true,
  // The engine compacts. agy 1.5.30 does compact on a bare `/compact` (its own transcript gets a
  // CHECKPOINT), but tells the ACP client nothing: no `compaction_update`, no text, and the one
  // `usage_update` of that turn is the summary request's size, which rises. Polvo cannot see it
  // happen (live probe, C-P11, docs/reviews/ui-qol-pass-compaction.probes.md). The self path is
  // kept in the base and the profile; turn these back on once agy reports its compactions.
  compaction: "engine",
  manualCompact: false,
  compactionDropDetect: false,
  // agy asks through the ACP bridge (`RunPermissions`), never the MCP `permission` tool.
  permissionPrompt: false,
  hostPrompts: true,
  extraDirs: true,
  // On the space's own sign-in only (`Harness.ownLoginAutonomy`): no model proxy.
  autonomy: true,
};

/** Why a read-only run is not started on agy (review H2). Never retried. */
export const ANTIGRAVITY_NO_READ_ONLY =
  "Antigravity cannot run read-only yet: it changes files in its folder without asking, so polvo did not start this read-only run.";

/** agy's sign-in file, under `<gemini dir>/antigravity-cli/` (spike 3, A1). */
export const AGY_TOKEN_FILE = "antigravity-oauth-token";
const HOME_DIR = "agy-home";
const GEMINI_DIR = "agy-gemini";
const CLI_DIR = "antigravity-cli";

const geminiDir = (req: RunRequest) => join(req.runDir, GEMINI_DIR);
const stateOf = (req: RunRequest) => (req.stateDir ? join(req.stateDir, ANTIGRAVITY_ID) : null);

/** The space's Google sign-in token file, relative to its state folder (stored by login.ts's recipe). */
export const ANTIGRAVITY_LOGIN_STORE = join(ANTIGRAVITY_ID, "signin", AGY_TOKEN_FILE);

/** The space's sign-in folder: where the Google sign-in's token file is kept between runs. */
export const signInDir = (stateDir: string) => join(stateDir, ANTIGRAVITY_ID, "signin");

/** The run's folders. A computer run keeps its HOME; its `--gemini-dir` is the run's own still. */
export function antigravityHomes(req: RunRequest): AcpHomes {
  const computer = acpComputerRun(req);
  const home = join(req.runDir, HOME_DIR);
  const gemini = geminiDir(req);
  const state = stateOf(req);
  return {
    env: computer ? {} : { HOME: home },
    args: ["--gemini-dir", gemini],
    // Not the sign-in folder: polvo's sign-in makes it, and no run may write in it.
    make: state ? [join(state, "conversations")] : [],
    perRun: [...(computer ? [] : [home]), gemini, join(gemini, CLI_DIR)],
  };
}

export type { AcpLink };

/**
 * The links a run needs besides its folders (the profile's `links`; `@polvo/acp` checks and makes
 * them after the folders):
 *
 * - `<gemini>/antigravity-cli/conversations` → `<stateDir>/antigravity/conversations`;
 * - `<gemini>/antigravity-cli/antigravity-oauth-token` → the developer's own token file (a
 *   `login` sign-in), or the space's (`space`, `ANTIGRAVITY_LOGIN_STORE`), never with an API key;
 * - development on macOS, where the sign-in is in the keychain: `<HOME>/Library/Keychains` → the
 *   developer's (spike 2, G1).
 */
export function antigravityLinks(i: Pick<LaunchInput, "req" | "auth">): AcpLink[] {
  const { req, auth } = i;
  const cli = join(geminiDir(req), CLI_DIR);
  const links: AcpLink[] = [];
  const state = stateOf(req);
  if (state) links.push({ path: join(cli, "conversations"), target: join(state, "conversations") });
  if (auth.kind === "login") {
    links.push({ path: join(cli, AGY_TOKEN_FILE), target: join(auth.home, ".gemini", CLI_DIR, AGY_TOKEN_FILE) });
    links.push({ path: join(req.runDir, HOME_DIR, "Library", "Keychains"), target: join(auth.home, "Library", "Keychains") });
  } else if (auth.kind === "space" && req.stateDir)
    links.push({ path: join(cli, AGY_TOKEN_FILE), target: join(req.stateDir, ANTIGRAVITY_LOGIN_STORE) });
  return links;
}

/** polvo's MCP server is always `polvo`; agy names its tools `mcp_<server>_<tool>` (spike 2). */
const APP_PREFIX = "mcp_polvo_";

/**
 * The polvo tool behind an agy tool call: its `name` (`mcp_polvo_<tool>`), else, for kind `other`
 * only, its title (`Run mcp_polvo_<tool>`). agy marks MCP calls no other way: `kind` is `other`,
 * no `_meta`. A command titled `Run mcp_polvo_<tool>` is not one (review L7).
 */
export function antigravityAppTool(call: ToolCallView): string | null {
  const titled = call.kind === "other" && call.title.startsWith("Run ") ? call.title.slice("Run ".length) : "";
  const name = call.name ?? titled;
  return name.startsWith(APP_PREFIX) && name.length > APP_PREFIX.length ? name.slice(APP_PREFIX.length) : null;
}

const str = (raw: Record<string, unknown>, key: string) => (typeof raw[key] === "string" ? raw[key] : undefined);

/** The path fields of agy's raw input (spike 3: `Path`). */
const pathFields = (raw: Record<string, unknown>): string[] => {
  const path = str(raw, "Path");
  return path ? [path] : [];
};

/**
 * The card's tool name and input. The name is agy's own (`run_command`, `write_file`,
 * `mcp_polvo_…`), stable across calls; else the kind. The input in polvo's canonical keys where
 * agy's are known (spike 3: `CommandLine`, `Path`, `toolSummary`), else agy's raw input.
 */
export function antigravityDescribe(call: ToolCallView): { toolName: string; input: Record<string, unknown> } {
  const raw = call.rawInput ?? {};
  const command = str(raw, "CommandLine");
  const file = command ? undefined : (str(raw, "Path") ?? call.locations?.[0]?.path);
  const description = str(raw, "toolSummary");
  const input = {
    ...(command ? { command } : {}),
    ...(file ? { file_path: file } : {}),
    ...(description ? { description } : {}),
  };
  return {
    toolName: call.name || call.kind || "tool",
    input: Object.keys(input).length > 0 ? input : raw,
  };
}

const auth: AcpProfile["auth"] = {
  // agy hands its whole environment to the commands it runs (spike 3, A4): the key is readable
  // by the agent. The Google sign-in travels as a file, not in the environment.
  env: (a: AcpAuth): Record<string, string> => (a.kind === "secret" ? { GEMINI_API_KEY: a.value } : {}),
  metered: (a) => a.kind === "secret",
  notSignedIn:
    "Antigravity is not signed in. Sign in with Google or add a Gemini API key on the Antigravity plugin page.",
};

export const antigravityProfile: AcpProfile = {
  id: ANTIGRAVITY_ID,
  name: "Antigravity",
  modelHosts: ANTIGRAVITY_MODEL_HOSTS,
  capabilities: ANTIGRAVITY_CAPABILITIES,
  models: ANTIGRAVITY_MODELS,
  launch: ({ bins }) => ({ argv: [bins[ANTIGRAVITY_ID]!, "acp"], env: { ...AGY_AUTO_UPDATE_OFF } }),
  homes: antigravityHomes,
  links: antigravityLinks,
  // A computer run: agy from the harness root, nothing from the host, the engine's env unchanged.
  computer: { hostBins: [] },
  // `default` asks for every command, write outside the folder and tool call (spike 3, A3); a
  // change inside the folder is not asked (`unaskedWrites`). agy on a host where its terminal
  // sandbox works may start in `auto`: hardening moves it back.
  modes: { read: "default", edit: "default" },
  forbiddenModes: ["auto"],
  // `set_mode default` on a session that reports `default` answers `{}` with no update at all
  // (spike 2 logs raw-agy-{cancel,instr,mcpacp,resume1,resume2-*}.jsonl). A real change was never
  // recorded: from another mode a report is still required, and its absence fails closed.
  modeReport: "changes",
  modelOptions: () => [],
  // agy ignores the standard `systemPrompt`; this is its only persona channel (spike 2). Sent on
  // new, resume and load alike, the same bytes each time.
  sessionMeta: ({ req }) =>
    req.instructions ? { antigravity: { systemPrompt: { append: req.instructions } } } : undefined,
  persona: "meta",
  // HTTP works though agy does not advertise it (spike 2); the token travels only in this message.
  mcpServer: (mcp) => ({
    type: "http",
    name: mcp.name,
    url: mcp.url,
    headers: [{ name: "Authorization", value: `Bearer ${mcp.token}` }],
  }),
  appTool: antigravityAppTool,
  describe: antigravityDescribe,
  // The agent's skills: agy reads `<dir>/.agents/skills` of every session folder (probed
  // 2026-11-26 on 1.5.17: listed, read without a request and followed, on resume too). Its
  // `--gemini-dir` (`skills/`, `config/skills/`) works as well, but the run can write there.
  skills: "extraRoot",
  // Read from the run's folder and each parent up to the checkout root, and from every extra
  // folder, and run without asking: hooks, MCP servers, a personal customizations folder (spike
  // 2, G4; spike 3, A6). None can be switched off, so they are removed before the run.
  controlFiles: [".agents", ".gemini/config.json"],
  // The results its tools saved (`brain/<id>/.system_generated/steps/<n>/output.txt`) are read
  // again by the agent's `read` tool (#548); no command, the sign-in link and the rest of the run's folder are not.
  readableInRun: (req) => [join(geminiDir(req), CLI_DIR, "brain")],
  // An edit's old and new text (spike 2: `rawInput {Path, Target, Replacement}`): text, not paths,
  // so a note that mentions `.agents` is not refused for it (#365).
  textKeys: ["Target", "Replacement"],
  // Edits inside the folder reach no permission request (review H2): read runs are refused, and
  // a reported file change whose path names `.agents` or `.gemini/config.json` ends the run. The
  // path is `Path` in agy's raw input (spike 3), never `Content` or `toolSummary` (review N1).
  unaskedWrites: { readOnly: ANTIGRAVITY_NO_READ_ONLY, paths: (call) => pathFields(call.rawInput ?? {}) },
  auth,
};
