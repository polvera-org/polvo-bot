// What makes one ACP agent different from another: an `AcpProfile` is data plus a few pure
// functions. It never spawns and never reads the disk; `local.ts` does that with what it returns.
// Every per-agent difference the base knows about is one field here (design §2).
import type {
  HarnessBilling,
  HarnessCapabilities,
  HarnessDiff,
  HarnessModel,
  Logger,
  Redactor,
  RunPermissionsService,
  RunRequest,
  SpaceRef,
  StepKind,
  UpstreamAuth,
} from "@polvo/kernel";

/**
 * How a run signs in. Lent for the length of one call, never returned (`AcpAuthLender`).
 * - `secret`: a stored key or token, handed to the profile's `auth.env`.
 * - `login`: development only, the developer's own CLI login under `home`.
 * - `space`: the space's own subscription login, a file polvo's sign-in stored in the space's
 *   state folder (`req.stateDir`); the profile links it into the run. Not billed per token.
 * - `none`: nothing to sign in with.
 */
export type AcpAuth =
  | { kind: "secret"; value: string }
  | { kind: "login"; home: string; user: string }
  | { kind: "space" }
  | { kind: "none" };

/**
 * Lends a run's sign-in to `fn` for the length of the call. A stored secret lives only inside the
 * plugin's `ctx.secrets.use`, so the work that needs it (spawning the child) runs inside `fn`.
 */
export type AcpAuthLender = <T>(fn: (auth: AcpAuth) => Promise<T>) => Promise<T>;

export interface AcpAuthProfile {
  /** Env the credential travels in, by its shape (Claude: OAuth token vs API key). */
  env(auth: AcpAuth): Record<string, string>;
  /**
   * True when the sign-in is billed per token (forces metered billing). Asked for every kind but
   * `none`; a `space` login is the space's own subscription and should answer false.
   */
  metered(auth: AcpAuth): boolean;
  /** The sentence for health and for a sign-in refusal (-32000) on session/new. */
  notSignedIn: string;
  /**
   * What the launch said on stderr about the sign-in it was lent, read when the agent then
   * answered "not signed in": a sentence that replaces `notSignedIn`, or null. For a sign-in the
   * agent reads from a file, a file that is stored but cannot be read where the run is (#389).
   * The base stops the agent first, so the whole of stderr is there; it redacts the sentence.
   */
  signInProblem?: (stderr: string) => string | null;
}

/**
 * Where the agent keeps its user-level state for a run. Every folder is absolute.
 * `perRun` folders are made before the run and removed with it; they must be inside `req.runDir`.
 * `make` folders are made and kept (resume needs them); inside `req.stateDir` or `req.runDir`.
 * The base adds `env` to the child's env and appends `args` to the launch's argv; `launch` gets
 * the homes to read, not to repeat.
 */
export interface AcpHomes {
  env: Record<string, string>;
  args: string[];
  make: string[];
  perRun: string[];
}

/**
 * A symlink a run needs besides its folders, made after them. `path` must be inside one of the
 * homes' `perRun` folders; `target` inside `req.stateDir` or, in development with no run user, the
 * developer's own login home (`auth.home`). Anything else refuses the run.
 */
export interface AcpLink {
  path: string;
  target: string;
}

export interface LaunchInput {
  req: RunRequest;
  /** id → absolute path of each pinned artifact (`AcpPluginOptions.bins`). */
  bins: Record<string, string>;
  homes: AcpHomes;
  auth: AcpAuth;
}

export interface SessionInput {
  req: RunRequest;
  mode: "start" | "resume";
  options: AcpPluginOptions;
}

/** A tool call as the base knows it: `tool_call`, merged with its updates and a request's copy. */
export interface ToolCallView {
  toolCallId: string;
  title: string;
  kind: string;
  rawInput?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  /** A non-standard field some agents send (Antigravity). */
  name?: string;
  locations?: { path: string }[];
  /** The first diff of the call, for the owner's card. */
  diff?: { path: string; oldText?: string; newText: string };
  /** Every diff the call carried, across its updates: the latest text per path, for its row. */
  diffs?: HarnessDiff[];
  /**
   * The path of every diff the call carried, across its updates; "" for a diff with no usable
   * path. For the bridge's rules, which must see every file a call changes (review S1).
   */
  diffPaths?: string[];
}

/** What the owner reads about a JSON-RPC error, and whether a fresh attempt could help. */
export interface AcpFailure {
  message: string;
  retry: boolean;
}

export interface AcpProfile {
  /** The harness id: "claude", "codex", "antigravity". */
  id: string;
  name: string;
  modelHosts: string[];
  /**
   * Env names the agent reads for its own sign-in or removes from its commands (`Harness.reservedEnv`,
   * #394): the engine sets none of them for the run's own use. Absent: none.
   */
  reservedEnv?: readonly string[];
  capabilities: HarnessCapabilities;
  /** A static list; the ids are what `session/set_config_option` takes for `model`. */
  models: HarnessModel[];
  /** The `bins` key a probe's `binary` stands for. Default: the profile id. */
  probeBin?: string;

  /**
   * argv after resolving the pinned paths, and env on top of req.env, the homes' env and the
   * sign-in's env (`auth.env`, or `proxyEnv` through the model proxy). No secret in argv.
   */
  launch(i: LaunchInput): { argv: string[]; env: Record<string, string> };
  /** The agent's user-level folders for this run (see `AcpHomes`). */
  homes(req: RunRequest): AcpHomes;
  /** Links made in the per-run folders, to state that outlives the run (see `AcpLink`). */
  links?(i: LaunchInput): AcpLink[];
  /**
   * Where the agent's process starts. Absent: through the launcher bound for harness runs
   * (`currentRunLauncher`), so with a sandbox launcher inside the run's sandbox. `host`: through
   * the launcher bound for everything else (`currentLauncher`), so on this host as the run user
   * even when harness runs are sandboxed. Only for an agent that runs every tool in a sandbox of
   * its own making and nothing of the run in its own process; the spec is the same
   * (`launchSpecOf`), so the run user, its limits and its sweep hold as for any local run.
   */
  placement?: "host";
  /**
   * More folders for the session's `additionalDirectories`, after `req.extraDirs` and the skills
   * folder (absolute paths; one already listed is not repeated). For an agent whose tools see
   * only the session's folders (a sandbox of its own): the memory folders and the git mirrors,
   * which any other agent reaches through the run's own file system.
   */
  sessionDirs?(req: RunRequest): string[];

  /** The same ids in ask and auto; never a bypass or auto mode. */
  modes: { read: string; edit: string };
  /** Mode ids that must never be current. Seeing one after hardening is fatal. */
  forbiddenModes: string[];
  /**
   * When the agent reports its mode after `session/set_mode` (in the answer, a
   * `current_mode_update` or the mode in a `config_option_update`).
   * - `always` (default): every time, even when the mode did not change. No report is fatal.
   * - `changes`: only when the mode changed. A set_mode to the mode the session itself just
   *   reported (session/new, load or resume) is then taken without a report; any other still
   *   needs one, and a later report of another mode still ends the run.
   */
  modeReport?: "always" | "changes";
  /** Extra config options sent with the model (reasoning_effort, thought_level). */
  modelOptions(model: string | null): { configId: string; value: string }[];
  /**
   * The `model` config value for a polvo model id, when the agent lists it under another value
   * (Claude: `claude-haiku-5-5` is the option `haiku`, and the agent echoes `haiku`). Default: the
   * id itself. When the session's `model` option lists the id itself but not this value, the id
   * is sent instead. Hardening checks the echo against what was sent (and `sameModel`).
   */
  modelValue?(model: string): string;
  /**
   * True when two `model` values name the same model (Claude: `fable` and `claude-fable-5-2`), so
   * an agent that echoes another name of the model sent still passes hardening. Never true for two
   * different models. Absent: the echo must be the value sent.
   */
  sameModel?(a: string, b: string): boolean;

  /** session/new|load|resume `_meta`, built per run (Claude's options, Antigravity's persona). */
  sessionMeta(i: SessionInput): Record<string, unknown> | undefined;
  /**
   * `std`: `req.instructions` as the systemPrompt append on session/new, resume and load alike
   * (byte-identical across a session, so the prompt cache holds). `meta`: the profile put it in
   * `sessionMeta`. Either way `req.context` goes with the prompt, never in the system prompt.
   */
  persona: "std" | "meta";
  /** The line above the attachment list in the prompt; default names no tool. */
  attachmentsLine?: string;
  /** How `req.mcp` becomes a session/new `mcpServers` entry. */
  mcpServer(mcp: NonNullable<RunRequest["mcp"]>): unknown;
  /** The polvo tool behind a tool call or permission request, or null. Drives `origin: "app"`. */
  appTool(call: ToolCallView): string | null;
  /** A stable tool name for rules and cards ("Bash", "shell", "edit"), and the card's input. */
  describe(call: ToolCallView): { toolName: string; input: Record<string, unknown> };
  /**
   * The kind of a call's row when the agent's own tool names say it better than the ACP `kind`
   * (Claude: its CLI tool names), or null for the ACP kind's. Asked after `appTool`.
   */
  stepKind?(call: ToolCallView): StepKind | null;

  /**
   * The run's input and output tokens from a `session/prompt` answer's `usage`, for an agent whose
   * `inputTokens` leaves out part of what the model read (cache reads and writes counted apart);
   * null: none. Absent: `inputTokens` and `outputTokens` as they are. `cacheReadTokens` and
   * `cacheWriteTokens`: the part of the input read from and written to the prompt cache, which
   * the engine prices apart (#359).
   */
  usage?(usage: Record<string, unknown>): AcpTokenUsage | null;
  /**
   * The tokens of one model request from a `usage_update`, for an agent that sends one per request;
   * null for an update that is no request (a compaction). Each becomes a `usage` delta, so the run's
   * tokens count while it works, once per request; the `session/prompt` answer's total then
   * replaces them. Absent: the run's tokens come with the answer only.
   */
  requestUsage?(update: Record<string, unknown>): AcpTokenUsage | null;
  /** USD cost of the run so far from a `usage_update`, or null. Absent: capability cost "none". */
  cost?(update: Record<string, unknown>, req: RunRequest): number | null;
  /** Agent text that is the adapter talking, not the model. Dropped. */
  noise?(text: string): boolean;
  /** JSON-RPC error (`data` as the agent sent it, unchecked) → what the owner reads; null for the default mapping. */
  classifyError?(err: { code: number; message: string; data?: unknown }): AcpFailure | null;
  /**
   * The agent compacted its own context, read from a `usage_update`; null when the update says no
   * such thing. Only with capability `compaction: "self"`: the base then emits `compacted`.
   */
  compaction?(update: Record<string, unknown>): AcpCompaction | null;
  /**
   * The counts a `compaction_update` carries in its `_meta`, in the agent's own shape (crabagent:
   * `_meta.sandcrab.{tokensBefore,tokensAfter}`); null or absent fields when it names none. Only
   * with capability `compaction: "self"`. They win over what the base saw itself: `preTokens` over
   * the last `usage_update` before the compaction, `postTokens` over the one around its end. The
   * trigger is never read here: a run with purpose `compact` is manual, any other automatic.
   * Absent: the base reads only the `usage_update`s.
   */
  compactionCounts?(update: Record<string, unknown>): Omit<AcpCompaction, "trigger"> | null;
  /**
   * A `failed` `compaction_update` that only says there was nothing to compact (crabagent:
   * `_meta.sandcrab.nothingToCompact`): the conversation is unchanged and that is no error, so the
   * base reports nothing; the agent's own message says so. Absent: every `failed` is an error.
   */
  compactionNothingToCompact?(update: Record<string, unknown>): boolean;
  /**
   * The size after a compaction that the `usage_update` around a `compaction_update` carries is the
   * agent's own estimate, not a count from the provider (Codex: `recompute_token_usage()`): the
   * `compacted` event then says `postTokensEstimated`. Absent: false.
   */
  compactionPostEstimated?: boolean;
  /**
   * Why a turn that did not end by itself stopped, from the `session/prompt` answer (a stop reason
   * other than `end_turn` and `cancelled`), for the owner; null for the agent's text so far. It
   * becomes the failed result's text.
   */
  stopMessage?(answer: Record<string, unknown>): string | null;

  /**
   * How the agent gets the agent's skills (`req.skills`). `extraRoot`: it loads
   * `<folder>/.agents/skills/<name>/SKILL.md` from every folder of the session's
   * `additionalDirectories` (Codex through its adapter, Antigravity). The base then writes them
   * into a folder of the space's state the run can read and not change, and adds it to the
   * session (`skills.ts`). `index`: for an agent that loads no skills itself (crabagent, #488):
   * the same folder and session folder, and an index of the skills (name, SKILL.md path,
   * description) after `req.instructions` in the `std` persona's systemPrompt append; the agent
   * reads a SKILL.md with its own file tool. Never for a summary or untrusted run. Absent: the
   * base gives none (Claude delivers its own as a plugin).
   */
  skills?: "extraRoot" | "index";
  /**
   * The folder in `req.stateDir` that holds the skills folders (`<it>/skills/<hash>`). Default:
   * the id. For an agent whose own folder of that name the run may write (crabagent's
   * `<stateDir>/crabagent`, where it makes its sessions folder): the skills folder must sit where
   * the run can only read.
   */
  skillsStateDir?: string;

  /**
   * Folders inside the run's own folder (`req.runDir`) where the agent keeps output it may read
   * again, such as the results its tools saved (#548). A call that only reads may name files in
   * them; one that changes anything, or runs a program, may not. Absent: none.
   */
  readableInRun?(req: RunRequest): string[];

  /** Paths (relative to a checkout root) removed before the run (design §7). */
  controlFiles: string[];
  /**
   * Keys of the agent's raw input whose value is text its tools write or match, never a path or a
   * command, that the bridge's own key rules do not read as text (agy's `Target` and
   * `Replacement`, #365): the control-file check skips them and the memory-folder rule does not
   * take them for paths. Matched exactly, at any depth. Absent: none.
   */
  textKeys?: string[];
  /**
   * Set for an agent that changes files in its folder without a permission request (Antigravity's
   * `default` mode), so the bridge never sees those changes (review H2). Then a `permission:
   * "read"` run is refused with `readOnly` (it cannot be held read-only), and every reported tool
   * call is checked as it comes: a file change (edit, delete, move) whose path names a control
   * file, or one that changes something in a read run, ends the run. `paths`: the call's path
   * fields beyond `locations` and the diff (agy: `rawInput.Path`); never content or summaries.
   */
  unaskedWrites?: { readOnly: string; paths?(call: ToolCallView): string[] };
  /**
   * Set when the agent serves a computer run (`req.computer.box`) with the guarantees the Claude
   * `cli` transport gives one (`computer.ts`): every pinned artifact under the harness root but
   * `hostBins` (host tools such as node, outside every folder the run can write), and the
   * engine's env (HOME and PATH included) passed through unchanged. Absent: a computer run is
   * refused before the spawn, never retried.
   */
  computer?: { hostBins: string[] };
  /**
   * A run this agent must not take, for a reason of its own, said to the owner: checked before
   * the sign-in is lent and anything spawned, on start, resume and prepare, never retried. Never
   * asked for the health check, which is not a run. Absent: the base's own refusals only.
   */
  runRefusal?(req: RunRequest): string | null;
  auth: AcpAuthProfile;
  /** Model proxy env for a run with `req.modelProxy`. Absent: this agent has no proxy route. */
  proxyEnv?(proxy: { url: string; token: string }): Record<string, string>;
  upstreamAuth?(auth: AcpAuth): UpstreamAuth | null;
}

export interface AcpPluginOptions {
  /** id → absolute path of each pinned artifact the profile's launch names. */
  bins: Record<string, string>;
  auth?: AcpAuthLender;
  /** The plugin's approvals setting (`approvalsFromSettings`). */
  approvals: "ask" | "auto";
  /**
   * For an agent with no model-proxy route (Codex, Antigravity): its runs may work without
   * asking on the space's own sign-in. Not a setting: such a plugin passes `true`. Absent:
   * `Harness.ownLoginAutonomy` stays absent. Set: the harness reports it, true only while the
   * sign-in lent is the space's own (`space`) or a stored key (`secret`); and the
   * `approvals: "auto"` shortcut of `unasked` gives way to the engine's gate.
   */
  ownLoginAutonomy?: boolean;
  billing?: HarnessBilling;
  /** `ctx.services.maybe(RunPermissions)`. Absent: what would be asked is refused. */
  permissions?: RunPermissionsService | null;
  /**
   * `ctx.services.maybe(Redact)`. A failed call's cause is redacted with it before it is cut to
   * one line for the owner's card. Absent: only the run's own MCP token is taken out.
   */
  redact?: Redactor | null;
  space?: SpaceRef;
  log: Logger;
  /** Profile-specific options (Claude: extraAllowedTools, sandbox). */
  extra?: Record<string, unknown>;
  /** How long the child may stay after the result before its group is killed. Default 2000. */
  settleMs?: number;
  /** Where a computer run's pinned artifacts must lie. Default `/opt/polvo-harness`; tests only. */
  harnessRoot?: string;
  /**
   * Told whether the agent took the sign-in a run was lent: `accepted` once it opened (or
   * continued) the conversation, false when it answered "not signed in" before the prompt. Lets a
   * plugin remember a stored login the agent refused, for its health check (#389). Must not throw.
   */
  onSignIn?: (o: { req: RunRequest; auth: AcpAuth["kind"]; accepted: boolean }) => void;
}

/** A compaction the agent did itself, as a profile reads it (`compaction`, `compactionCounts`). */
export interface AcpCompaction {
  trigger: "auto" | "manual";
  /** Tokens the conversation held before compacting. */
  preTokens?: number;
  /** Tokens it holds after. */
  postTokens?: number;
  /** `postTokens` is the agent's own estimate, not a count from the provider. */
  postTokensEstimated?: boolean;
}

interface AcpTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}
