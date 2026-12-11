// The Claude Code command line for one run. Ported from cib:apps/agentd/src/harness/claude.ts
// `buildClaudeArgs` and checked against CLI 2.1.322 (see the README for what was run for real).
import { join, resolve, sep } from "node:path";

import { skillFiles, skillsRootOf, type SkillFile } from "@polvo/acp";
import { isCodedError } from "@polvo/base";
import { isAuxiliaryPurpose, mcpToolName, type RunRequest, type RunSkill } from "@polvo/kernel";

import { ClaudeError } from "./errors.js";

export const CLAUDE_HARNESS_ID = "claude";

/** The MCP tool the CLI asks when a harness tool would need a person's yes (`--permission-prompt-tool`). */
export const PERMISSION_TOOL = "permission";

const READ_TOOLS = ["Read", "Glob", "Grep"];
const EDIT_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep", "Bash"];
const WEB_TOOLS = ["WebFetch", "WebSearch"];
/** Untrusted edit runs (design §6.1.5): file edits, never a shell. */
const UNTRUSTED_EDIT_TOOLS = ["Edit", "Write"];
/** Untrusted runs: anything that starts a process, reaches the network or loads instructions. */
export const UNTRUSTED_DENIED = [
  "Bash",
  "BashOutput",
  "KillShell",
  "Skill",
  "SlashCommand",
  "Task",
  "NotebookEdit",
  ...WEB_TOOLS,
];
/** Never allowed bare: they get path-scoped rules. Bash goes through its own prefix rules. */
const SCOPED_TOOLS = ["Read", "Glob", "Grep", "Write", "Edit", "Bash"];

/**
 * Shell commands an `edit` run may use without asking: what building and checking a small site
 * needs. Prefix rules (`Bash(npm:*)`). In `acceptEdits` mode the CLI already allows read-only
 * commands (ls, cat, uname, whoami) and file commands in the working directory (rm, mv, mkdir,
 * echo > file) by itself; verified on 2.1.322.
 */
export const DEFAULT_BASH_ALLOW = [
  "npm",
  "npx",
  "pnpm",
  "node",
  "polvo-site",
  "git status",
  "git diff",
  "git log",
].map((p) => `Bash(${p}:*)`);

/** Home paths no run may read or change, whatever the mode. */
export const SENSITIVE_HOME = [
  ".ssh/**",
  ".aws/**",
  ".config/**",
  ".gnupg/**",
  ".docker/**",
  ".kube/**",
  ".claude.json",
  ".netrc",
  ".npmrc",
  "Library/Keychains/**",
];

/**
 * Under `~/.claude` (the CLI's own folder): what no run may read. Never the whole folder: the CLI
 * saves a large tool output to `projects/<project>/<session>/tool-results/` and tells the model to
 * read it there, and a deny beats the CLI's own allowance for that folder (2.1.332, both
 * transports). Without a deny the CLI reads its session's saved outputs without asking and asks
 * for anything else in the folder. `~/.claude` is never edited (`DENIED_ALWAYS`).
 */
export const CLAUDE_HOME_READ_DENIED = [
  // Every conversation's transcript, its subagents' and the prompt history.
  "**/*.jsonl",
  ".credentials.json",
  // Copies of ~/.claude.json, the shell's environment, other folders' file copies and plans.
  "backups/**",
  "session-env/**",
  "shell-snapshots/**",
  "file-history/**",
  "plans/**",
  "todos/**",
];

// One string on purpose, as agentd: these are deny entries, not calls.
const DENIED_GIT =
  "commit reset checkout switch branch worktree config remote rebase merge push".split(" ");
/**
 * Shell prefixes denied to a standard run. A computer run (agent's computer design 3, 7) drops
 * them: it has git, gh and the internet on purpose, and a prefix rule is no boundary anyway (it
 * matches the literal command only, spike A0 item 5).
 */
export const DENIED_SHELL = [
  ...DENIED_GIT.map((v) => `Bash(git ${v}:*)`),
  "Bash(git * --output*)", // `git diff --output=<file>` writes anywhere
  "Bash(curl:*)",
  "Bash(wget:*)",
];
const DENIED_ALWAYS = [
  "Read(**/.env*)",
  "Read(**/*.pem)",
  "Read(**/id_*)",
  // Credentials in a home directory. `~` is the CLI's HOME: the owner's own in development.
  ...SENSITIVE_HOME.flatMap((p) => ["Read", "Edit", "Write"].map((t) => `${t}(~/${p})`)),
  ...["Edit", "Write"].map((t) => `${t}(~/.claude/**)`),
  ...CLAUDE_HOME_READ_DENIED.map((p) => `Read(~/.claude/${p})`),
  // Settings the CLI could load on --resume must never be agent-writable.
  ...["Edit", "Write"].flatMap((t) => [`${t}(.claude/**)`, `${t}(**/.claude/**)`]),
];
const OUTSIDE_ROOTS = [
  "/etc",
  "/root",
  "/home",
  "/Users",
  "/var",
  "/srv",
  "/opt",
  "/proc",
  "/sys",
  "/tmp",
  "/private",
];

const MAC_LINKS: Record<string, string[]> = {
  "/tmp": ["/private/tmp"],
  "/var": ["/private/var"],
  "/etc": ["/private/etc"],
};

/**
 * Read and edit denies for absolute roots that do not hold `workdir` or any of `keep` (`//` is the
 * filesystem root in rules; a deny beats an allow). The root that holds them (`/Users` in
 * development) is not denied: a read there outside the allowed folders is not allowed either, so
 * it is refused, or asked through the permission tool.
 */
export function outsideDenies(workdir: string, keep: string[] = []): string[] {
  const paths = [workdir, ...keep].map((p) => resolve(p));
  const holds = (root: string) => paths.some((p) => p === root || p.startsWith(root + sep));
  // macOS: /tmp, /var and /etc are links into /private, and the CLI matches rules on both
  // spellings (a `//tmp/**` deny refused edits in a /private/tmp checkout on 2.1.322).
  const linked = (root: string) =>
    holds(root) ||
    (MAC_LINKS[root] ?? []).some(holds) ||
    (root === "/private" && Object.keys(MAC_LINKS).some(holds));
  return OUTSIDE_ROOTS.filter((r) => !linked(r)).flatMap((r) =>
    ["Read", "Edit", "Write"].map((t) => `${t}(/${r}/**)`),
  );
}

/** The per-run directory holds the MCP bearer token: the run may not read, list or change it. */
export function runDirDenies(runDir: string): string[] {
  const p = resolve(runDir);
  return [
    ...["Read", "Edit", "Write"].map((t) => `${t}(/${p}/**)`),
    `Bash(ls *${p}*)`,
    `Bash(cat *${p}*)`,
  ];
}

/** The fallback place of the skills plugin, without a state folder: in the runDir, as before. */
export const SKILLS_PLUGIN_DIR = "claude-plugin";
/** The plugin name; skills appear to the model as `polvo:<name>`. */
export const SKILLS_PLUGIN_NAME = "polvo";

/**
 * The skills as a CLI plugin, paths relative to its folder: `.claude-plugin/plugin.json`, then
 * `skills/<slug>/SKILL.md` and its bundled files as the ACP base lays them out (`skillFiles`).
 * Throws `ClaudeError("bad_path")` on a bundled file that escapes its skill folder.
 */
export function claudeSkillFiles(skills: RunSkill[]): SkillFile[] {
  const manifest = JSON.stringify({
    name: SKILLS_PLUGIN_NAME,
    version: "1.0.0",
    description: "Skills of this polvo agent",
  });
  try {
    return [{ path: join(".claude-plugin", "plugin.json"), content: manifest }, ...skillFiles(skills, "skills")];
  } catch (err) {
    if (isCodedError(err, "bad_path")) throw new ClaudeError("bad_path", err.message, { cause: err });
    throw err;
  }
}

/** Whether a run gets the skills plugin: it has skills and is neither a summary nor untrusted. */
export function hasSkillsPlugin(req: Pick<RunRequest, "skills" | "purpose" | "profile">): boolean {
  return req.skills.length > 0 && !isAuxiliaryPurpose(req.purpose) && req.profile !== "untrusted";
}

/**
 * The run's skills folder outside its runDir, resolved: `<stateDir>/claude/skills/<hash>`
 * (`skillsRootOf`, the ACP base's shape), named for the plugin's files and shared by every run of
 * the space with the same skills; or null (no skills, or no state folder). The runDir stays
 * wholly denied (it holds the MCP token), so the plugin lives where the run may read it: the
 * space's state folder, which every isolation mode already gives the run (a launch folder,
 * `launchSpecOf`), host-owned and not writable by the run user. Its bundled files
 * (`references/`) are read with Read: allowed, never edited. Throws as `claudeSkillFiles` does.
 */
export function readableSkillsDirOf(
  req: Pick<RunRequest, "skills" | "purpose" | "profile" | "stateDir">,
): string | null {
  if (!hasSkillsPlugin(req) || !req.stateDir) return null;
  return skillsRootOf(resolve(req.stateDir), CLAUDE_HARNESS_ID, claudeSkillFiles(req.skills));
}

/**
 * Where the run's skills plugin is written, or null: `readableSkillsDirOf`, else (an engine that
 * gives no state folder) `<runDir>/claude-plugin`, where SKILL.md still loads through
 * `--plugin-dir` but the bundled files stay behind the runDir's deny.
 */
export function skillsPluginDirOf(
  req: Pick<RunRequest, "skills" | "purpose" | "profile" | "stateDir" | "runDir">,
): string | null {
  if (!hasSkillsPlugin(req)) return null;
  return readableSkillsDirOf(req) ?? join(req.runDir, SKILLS_PLUGIN_DIR);
}

/**
 * `Write(...)` deny rules with no `Edit(...)` rule for the same path. On 2.1.322 a `Write(path)`
 * rule matches nothing; only `Edit(path)` covers the file-writing tools (spike S8). Under
 * `--dangerously-skip-permissions` the Edit rule is the only thing that stops the write, so a
 * Write rule shipped alone protects nothing. Must stay empty.
 */
export function writeDeniesWithoutEdit(deny: string[]): string[] {
  const set = new Set(deny);
  return deny.filter((r) => r.startsWith("Write(") && !set.has(`Edit(${r.slice("Write(".length)}`));
}

/** The CLI's flag for a run with permissions skipped (design 9.3), checked on 2.1.322. */
export const SKIP_PERMISSIONS_FLAG = "--dangerously-skip-permissions";

/**
 * Work without asking, as the adapter re-checks it: the engine's gate said yes, and nothing here
 * says no. Never untrusted, never a read or summary run, never without a run user or as root (the
 * CLI refuses root, and `IS_SANDBOX` would lift that, so it is never set either), never
 * without the model proxy (without it the run's env holds the owner's own sign-in), and never
 * without the per-run process limits (W12).
 */
export function autonomousRun(
  req: Pick<
    RunRequest,
    "autonomy" | "profile" | "permission" | "purpose" | "runAs" | "modelProxy" | "processLimits"
  >,
): boolean {
  return (
    req.autonomy === true &&
    req.modelProxy != null &&
    req.processLimits != null &&
    req.profile !== "untrusted" &&
    req.permission === "edit" &&
    !isAuxiliaryPurpose(req.purpose) &&
    // No run user reads as uid 0: refused like root.
    (req.runAs?.uid ?? 0) !== 0 &&
    (req.runAs?.gid ?? 0) !== 0
  );
}

export interface ClaudeArgsInput {
  req: RunRequest;
  /** `--session-id` on start, `--resume` on resume. */
  mode: "start" | "resume";
  conversationId: string;
  /** The per-run settings file (`claude-settings.json`), passed with `--settings`. */
  settingsFile: string | null;
  mcpConfigFile: string | null;
  instructionsFile: string | null;
  pluginDir: string | null;
  /** Route prompts for the harness's own tools to `mcp__polvo__permission` instead of denying them. */
  permissionTool: boolean;
  /** Extra permission rules from the plugin's settings, e.g. `Bash(make:*)`. */
  extraAllowedTools?: string[];
}

const unique = <T>(list: T[]): T[] => [...new Set(list)];

/**
 * A computer run (agent's computer design 2): the engine's gate set `computer.box`. Never for an
 * untrusted or summary run, whatever the request says.
 */
export function computerRun(req: Pick<RunRequest, "computer" | "profile" | "purpose">): boolean {
  return req.computer?.box === true && req.profile !== "untrusted" && !isAuxiliaryPurpose(req.purpose);
}

/** `dir` resolved, when it lies outside the workdir (else the workdir rules cover it). */
function outsideWorkdir(workdir: string, dir: string | null | undefined): string | null {
  if (!dir) return null;
  const d = resolve(dir);
  const wd = resolve(workdir);
  return d === wd || d.startsWith(wd + sep) ? null : d;
}

/** The run's memory folder, resolved, when it lies outside the workdir (else the workdir rules cover it). */
export function memoryDirOf(req: Pick<RunRequest, "workdir" | "memoryDir">): string | null {
  return outsideWorkdir(req.workdir, req.memoryDir);
}

/**
 * The run's memory folders, resolved, each outside the workdir: the agent's own and the space's
 * shared one (`knowledgeDir`, agent memory design 3.1). Each gets the agent folder's rules; never
 * the memory root, whose `.git` is polvo's.
 */
export function memoryDirsOf(req: Pick<RunRequest, "workdir" | "memoryDir" | "knowledgeDir">): string[] {
  return unique(
    [memoryDirOf(req), outsideWorkdir(req.workdir, req.knowledgeDir)].filter((d): d is string => !!d),
  );
}

/**
 * The run's extra folders (the session's checkouts of the agent's other workspaces), resolved,
 * without any inside the workdir. Never for an untrusted run: that is one pinned checkout.
 */
export function extraDirsOf(req: Pick<RunRequest, "workdir" | "extraDirs" | "profile">): string[] {
  if (req.profile === "untrusted") return [];
  const wd = resolve(req.workdir);
  return unique(
    (req.extraDirs ?? []).map((d) => resolve(d)).filter((d) => d !== wd && !d.startsWith(wd + sep)),
  );
}

export interface ClaudeRulesInput {
  req: RunRequest;
  /** The run offers skills (a skills plugin folder was written for it). */
  skills: boolean;
  /** Extra permission rules from the plugin's settings, e.g. `Bash(make:*)`. */
  extraAllowedTools?: string[];
}

/** The built-in tools a run gets, its allow and deny rules, and its extra folders. */
export interface ClaudeRules {
  tools: string[];
  allow: string[];
  deny: string[];
  /** The agent's other folders (`--add-dir`, `additionalDirectories`). */
  addDirs: string[];
}

/**
 * A run's tools and permission rules, the same on both transports: `buildClaudeArgs` puts them on
 * the CLI's argv, the ACP profile (`acp.ts`) in `_meta.claudeCode.options`. Throws when a Write
 * deny would ship without its Edit twin (spike S8).
 */
export function claudeRules(o: ClaudeRulesInput): ClaudeRules {
  const { req } = o;
  // Design §6.1.5: file tools only, nothing carried in, nobody asked.
  const untrusted = req.profile === "untrusted";
  const summary = isAuxiliaryPurpose(req.purpose);
  const edit = req.permission === "edit" && !summary;
  // A computer run has the internet (design 7): the web tools are offered with it.
  const computer = computerRun(req);
  const web = (req.network || computer) && !summary && !untrusted;
  const skills = o.skills && !untrusted;

  const tools = untrusted
    ? [...READ_TOOLS, ...(edit ? UNTRUSTED_EDIT_TOOLS : [])]
    : unique([
        ...(edit ? EDIT_TOOLS : READ_TOOLS),
        ...(skills ? ["Skill"] : []),
        ...(web ? WEB_TOOLS : []),
      ]);
  const appTools = req.mcp && !summary && !untrusted ? req.mcp.tools.map(mcpToolName) : [];
  // Reads and edits are allowed in the checkout only (`Read` rules cover Glob and Grep, `Edit`
  // rules cover Write); anywhere else they are refused, or asked through the permission tool.
  const wd = resolve(req.workdir);
  // The agent's memory sits outside the checkout, linked in at `.polvo/memory/<agent>`: the CLI
  // checks the link's target, so the real folder gets the same rules as the checkout.
  // The space's shared folder (`knowledgeDir`) is linked in the same way and gets the same rules.
  const mems = untrusted ? [] : memoryDirsOf(req);
  // The agent's other folders: each its own checkout, with exactly the checkout's rules.
  const extra = extraDirsOf(req);
  // The run's skills folder (`readableSkillsDirOf`): SKILL.md loads through the plugin, its
  // bundled files (`references/`) are read with Read. Readable, never writable.
  const plugin = skills ? readableSkillsDirOf(req) : null;
  const allow = unique([
    `Read(/${wd}/**)`,
    ...extra.map((d) => `Read(/${d}/**)`),
    ...mems.map((m) => `Read(/${m}/**)`),
    ...(plugin ? [`Read(/${plugin}/**)`] : []),
    ...(edit ? [`Edit(/${wd}/**)`] : []),
    ...(edit ? extra.map((d) => `Edit(/${d}/**)`) : []),
    ...(edit ? mems.map((m) => `Edit(/${m}/**)`) : []),
    ...tools.filter((t) => !SCOPED_TOOLS.includes(t)),
    ...(edit && !untrusted ? DEFAULT_BASH_ALLOW : []),
    ...appTools,
    ...(edit && !untrusted ? (o.extraAllowedTools ?? []) : []),
  ]);
  const deny = unique([
    ...(computer ? [] : DENIED_SHELL),
    ...DENIED_ALWAYS,
    ...(web ? [] : WEB_TOOLS),
    ...(untrusted ? UNTRUSTED_DENIED : []),
    ...outsideDenies(req.workdir, [...extra, ...mems, ...(plugin ? [plugin] : [])]),
    ...(plugin ? ["Edit", "Write"].map((t) => `${t}(/${plugin}/**)`) : []),
    ...runDirDenies(req.runDir),
  ]);
  // Every Write deny has its Edit twin, or the run is not started (spike S8).
  const alone = writeDeniesWithoutEdit(deny);
  if (alone.length > 0)
    throw new ClaudeError(
      "refused_run",
      `a Write deny rule without its Edit twin: ${alone.join(", ")}`,
    );
  return { tools, allow, deny, addDirs: extra };
}

/**
 * The CLI's own dollar cap, a second line behind the engine's; null when the run has none. Its
 * relation to the cumulative conversation cost is unverified, so it gets the prior cost on top:
 * never stricter than meant.
 */
export function claudeBudgetUsd(req: Pick<RunRequest, "limits" | "priorCostMicrousd">): number | null {
  const cap = req.limits.maxCostMicrousd;
  if (!Number.isFinite(cap) || cap <= 0) return null;
  return (cap + Math.max(0, req.priorCostMicrousd)) / 1e6;
}

/** Argv after the binary. The prompt is not here (stdin), and neither is any secret. */
export function buildClaudeArgs(o: ClaudeArgsInput): string[] {
  const { req } = o;
  // Design §6.1.5: file tools only, nothing carried in, nobody asked. Enforced here, whatever the
  // request's other fields say.
  const untrusted = req.profile === "untrusted";
  if (untrusted && o.mode === "resume")
    throw new ClaudeError("refused_run", "an untrusted run never resumes a conversation");
  const summary = isAuxiliaryPurpose(req.purpose);
  const edit = req.permission === "edit" && !summary;
  const mcpConfigFile = untrusted ? null : o.mcpConfigFile;
  const { tools, allow, deny, addDirs: extra } = claudeRules({
    req,
    skills: o.pluginDir !== null,
    ...(o.extraAllowedTools ? { extraAllowedTools: o.extraAllowedTools } : {}),
  });
  // Work without asking (design 9.3): the flag replaces the permission mode, the prompts and the
  // allow list; the tools, the deny list, the limits and the model proxy stay. Never with
  // `--restricted`, which refuses it.
  const autonomous = autonomousRun(req);
  const routePrompts =
    !autonomous &&
    !untrusted &&
    o.permissionTool &&
    edit &&
    req.mcp !== null &&
    mcpConfigFile !== null;
  const permissions = autonomous
    ? [SKIP_PERMISSIONS_FLAG]
    : [
        // edit: file edits in the workdir are accepted. read: `dontAsk` denies anything not
        // allowed below; `plan` (architecture table 4.1) adds plan-file instructions to the
        // prompt and writes under ~/.claude/plans, so it is not used.
        "--permission-mode",
        edit ? "acceptEdits" : "dontAsk",
        ...(routePrompts
          ? [
              "--permission-prompts",
              "host",
              "--permission-prompt-tool",
              mcpToolName(PERMISSION_TOOL),
            ]
          : ["--permission-prompts", "none"]),
      ];

  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    ...(o.mode === "resume" ? ["--resume", o.conversationId] : ["--session-id", o.conversationId]),
    // A fork resumes a copy: what this run adds never reaches the original conversation.
    ...(o.mode === "resume" && req.fork ? ["--fork-session"] : []),
    // The agent's other folders, reachable besides the cwd.
    ...extra.flatMap((d) => ["--add-dir", d]),
    // No user, project or local settings: an agent-written .claude/settings.json in the checkout
    // would otherwise widen permissions on the next resume.
    "--setting-sources",
    "",
    ...(o.settingsFile ? ["--settings", o.settingsFile] : []),
    "--strict-mcp-config",
    ...(mcpConfigFile ? ["--mcp-config", mcpConfigFile] : []),
    ...permissions,
    "--tools",
    ...tools,
    ...(autonomous ? [] : ["--allowedTools", ...allow]),
    "--disallowedTools",
    ...deny,
    "--max-turns",
    String(Math.max(1, Math.floor(req.limits.maxTurns))),
  ];
  const budget = claudeBudgetUsd(req);
  if (budget !== null) args.push("--max-budget-usd", budget.toFixed(6));
  if (req.model) args.push("--model", req.model);
  if (o.instructionsFile) args.push("--append-system-prompt-file", o.instructionsFile);
  if (o.pluginDir && !untrusted) args.push("--plugin-dir", o.pluginDir);
  // The CLI refuses the two together (spike S8): a run that would carry both is not started.
  if (autonomous && args.includes("--restricted"))
    throw new ClaudeError(
      "refused_run",
      "--dangerously-skip-permissions cannot be combined with --restricted",
    );
  return args;
}
