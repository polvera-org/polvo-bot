// The host's answer to each call pi's gate sends (`gate-extension.ts`). pi has no approval gate of
// its own, so this is the whole of it for pi's own tools, in a fixed order that mirrors the ACP
// bridge (`@polvo/acp` bridge.ts):
//   1. a run that is not ready, or is ending, refuses everything
//   2. a summary run refuses every tool
//   3. an untrusted run refuses (the harness refuses such runs up front too)
//   4. a read run refuses anything but pi's read tools (read, grep, find, ls)
//   5. anything naming a control file (`.pi`, `.claude/`) or polvo's run folder is refused; a
//      command that only reads (`readOnlyCommand`) and grep's pattern may name a control file
//      (#365), never the run folder; and so is a path of pi's own tools that lands in one once
//      resolved (links followed, #450; for `read`, each spelling it opens when the path is missing,
//      `piReadVariants`), or one polvo cannot follow
//   6. a read tool whose every path is in the run's folders is allowed, without a card or notice
//   7. an edit or write wholly inside the agent's memory or the space's shared folder is allowed
//   8. a run working without asking (`req.autonomy`) allows, and records it on the run
//   9. otherwise the owner is asked (`RunPermissions`); without the service the answer is no
// It never throws and fails closed: an error anywhere is a refusal. Like the bridge's, the control
// file check is the only one that reads the disk: it follows each path of pi's own tools with the
// bridge's resolver (`landedIn`, #446/#450), as the kernel walks it and with `..` folded first as pi
// does, `~` against pi's HOME. The other checks (6, 7) are lexical: paths are resolved against the
// run's cwd as pi resolves them, a link inside a folder is not followed there; the run user's own
// walls still hold. This module runs on the host, in the RPC driver (`rpc.ts`), never inside pi's
// process, so it imports `@polvo/acp` like any host code; only `gate.mjs` must import nothing.
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { UNFOLLOWABLE, climbsInside, landedIn, readOnlyCommand } from "@polvo/acp";
import { isRecord } from "@polvo/base";
import type {
  Logger,
  RunPermissionRequest,
  RunPermissionsService,
  RunRequest,
  SpaceRef,
} from "@polvo/kernel";

import { PI_CONTROL_FILES } from "./files.js";
import type { GateCall } from "./gate-extension.js";
import { piToolSummary } from "./stream.js";

export type PiDecision = { allow: true; notice: boolean } | { allow: false; message: string };

export interface PiPermissionInput {
  call: GateCall;
  req: Pick<
    RunRequest,
    | "runId"
    | "workdir"
    | "home"
    | "runDir"
    | "memoryDir"
    | "knowledgeDir"
    | "extraDirs"
    | "permission"
    | "purpose"
    | "profile"
    | "autonomy"
  >;
  /** pi's HOME, where its tools expand `~`: the run's own (`PiRunFiles.home`), or the computer's. */
  home: string;
  /** The run's skills folder (`--skill`), read like the run's own folders. */
  skillsDir: string | null;
  permissions: RunPermissionsService | null | undefined;
  space: SpaceRef | null | undefined;
  log?: Logger;
  /** False before the run is set up and once it fails, is cancelled or has ended. */
  ready: () => boolean;
}

/** pi 1.8.0's tools that only read. */
const READ_TOOLS = new Set(["read", "grep", "find", "ls"]);
/** pi 1.8.0's tools that change files. */
const WRITE_TOOLS = new Set(["edit", "write"]);
/** Never approved whatever the run: Claude's settings folder, as in the ACP bridge. */
const ALWAYS_CONTROL = [".claude/"];
const CONTROL_NAMES = [...PI_CONTROL_FILES, ...ALWAYS_CONTROL];
/** polvo's tools: the gate answers those itself, by the run's grant; the host never allows one. */
const APP_PREFIX = "mcp__";

/** pi 1.8.0's tools that run a command: read by their words (`freeToName`), their paths not followed. */
const COMMAND_TOOLS = new Set(["bash", "powershell"]);

const KINDS: Readonly<Record<string, string>> = {
  bash: "execute",
  powershell: "execute",
  edit: "edit",
  write: "edit",
  read: "read",
  grep: "search",
  find: "search",
  ls: "search",
};

/** Keys whose value is text written or matched, never a path or a command (pi's write and edit). */
const TEXT_KEYS = new Set(["content", "oldText", "newText"]);

const WALK_MAX_DEPTH = 32;
const WALK_MAX_NODES = 20_000;

/**
 * Visits every value under `root` with the key it sits under (an array's items take the array's
 * key; an object's keys are visited as strings under the key `""`). False when it stopped at its
 * bounds before seeing everything.
 */
function walk(root: unknown, visit: (key: string, value: unknown) => void): boolean {
  let nodes = 0;
  const go = (key: string, v: unknown, depth: number): boolean => {
    if (++nodes > WALK_MAX_NODES || depth > WALK_MAX_DEPTH) return false;
    if (Array.isArray(v)) return v.every((x) => go(key, x, depth + 1));
    if (isRecord(v))
      return Object.entries(v).every(([k, x]) => {
        visit("", k);
        return go(k, x, depth + 1);
      });
    visit(key, v);
    return true;
  };
  return go("", root, 0);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * True when `text` names `name` as a path segment: `.pi`, `a/.pi/x`, `"rm -rf .pi"`. In any case,
 * as in the bridge: macOS's default file system ignores it, so `.PI` is the same folder.
 */
function namesPath(text: string, name: string): boolean {
  const bare = name.replace(/\/+$/, "");
  return new RegExp(`(^|[\\\\/\\s"'=:(\`@])${escape(bare)}($|[\\\\/\\s"';)\`])`, "i").test(text);
}

/**
 * The top-level argument that may name a control file (#365), or null: bash's `command` when the
 * command only reads (`readOnlyCommand`), grep's `pattern` (a regex matched against what files
 * hold). Its paths (`path`, `glob`) still count.
 */
function freeToName(call: GateCall): string | null {
  const args = isRecord(call.input) ? call.input : {};
  if (call.toolName === "bash" && typeof args.command === "string" && readOnlyCommand(args.command))
    return "command";
  return call.toolName === "grep" ? "pattern" : null;
}

/** What the call names that is refused outright, or null. */
function controlNamed(i: PiPermissionInput): string | null {
  const strings: { s: string; free: boolean }[] = [];
  const free = freeToName(i.call);
  const top = isRecord(i.call.input) ? i.call.input : {};
  // Only the top-level value itself is free: the same key deeper down is checked.
  const whole = walk(i.call.input, (k, v) => {
    if (typeof v === "string" && (k === "" || !TEXT_KEYS.has(k)))
      strings.push({ s: v, free: k === free && top[k] === v });
  });
  if (!whole) return "more than polvo can read";
  for (const { s, free: freed } of strings) {
    if (i.req.runDir && s.includes(i.req.runDir)) return "polvo's run folder";
    if (freed) continue;
    const hit = CONTROL_NAMES.find((n) => namesPath(s, n));
    if (hit) return hit;
  }
  return null;
}

/** pi 1.8.0's own path normalisation (`utils/paths.js`): NBSP-like spaces, `@` prefix. */
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/**
 * A path as pi resolves it against `cwd`, or null when it is not one this rule can place: `~` (the
 * run's HOME), a NUL, a `file:` URI that does not parse, anything but a string.
 */
function piPath(v: unknown, cwd: string): string | null {
  if (typeof v !== "string" || !v || v.includes("\0")) return null;
  let p = v.replace(UNICODE_SPACES, " ");
  if (p.startsWith("@")) p = p.slice(1);
  if (p === "~" || p.startsWith("~/")) return null;
  if (/^file:\/\//.test(p)) {
    try {
      p = fileURLToPath(p);
    } catch {
      // ignore: a `file:` URI with a host or a bad escape is not a path here
      return null;
    }
  }
  return isAbsolute(p) ? resolve(p) : resolve(cwd, p);
}

/** A spelling (`piSpelling`) that reads as a path wherever it sits: absolute or home-relative. */
const LOOKS_PATH = /^[/~]/;
/** Keys whose value is a pattern matched against names or text, never a path (grep, find). */
const PATTERN_KEYS = new Set(["pattern", "glob"]);

/**
 * `v` spelt as pi 1.8.0 opens it (`normalizePath`), for the bridge's resolver: `~` and `~/` kept
 * (`landedIn` expands them against pi's HOME), a `file://` URI as its path, an absolute path as
 * is, and anything else marked relative to the cwd, as pi takes it (`~x`, `c:/x` and `http://x`
 * are folders under the cwd to pi). Null for a NUL or a `file://` URI that does not parse: pi
 * fails such a call itself, and the lexical check has read it as written.
 */
function piSpelling(v: string): string | null {
  if (v.includes("\0")) return null;
  let p = v.replace(UNICODE_SPACES, " ");
  if (p.startsWith("@")) p = p.slice(1);
  if (p === "~" || p.startsWith("~/") || isAbsolute(p)) return p;
  if (/^file:\/\//.test(p)) {
    try {
      return fileURLToPath(p);
    } catch {
      // ignore: pi fails on such a URI before it opens anything
      return null;
    }
  }
  return `./${p}`;
}

/** U+202F and U+2019, by code point so the source holds no invisible or look-alike character. */
const NARROW_NBSP = String.fromCharCode(0x202f);
const CURLY_APOSTROPHE = String.fromCharCode(0x2019);

/**
 * The other spellings pi 1.8.0's `read` opens when `p` (resolved, as pi resolves it) is missing,
 * mirrored from `resolveReadPathAsync` in its `dist/core/tools/path-utils.js` (called by
 * `dist/core/tools/read.js`), in its order: a narrow no-break space before `AM.`/`PM.` in any case
 * (macOS screenshot names), the NFD form, `'` as a curly apostrophe, and NFD with the curly
 * apostrophe. Without `p` itself and without repeats. pi tries them on the whole path, cwd
 * included, so they are built on the resolved path too. pi's other tools open the path as given.
 */
export function piReadVariants(p: string): string[] {
  const nfd = p.normalize("NFD");
  const curly = (s: string) => s.replace(/'/g, CURLY_APOSTROPHE);
  const variants = [p.replace(/ (AM|PM)\./gi, `${NARROW_NBSP}$1.`), nfd, curly(p), curly(nfd)];
  return [...new Set(variants)].filter((v) => v !== p);
}

/** A spelling (`piSpelling`) resolved as pi's `resolveToCwd` does: `~` against HOME, `..` folded. */
function piResolved(spelling: string, cwd: string, home: string): string {
  if (spelling === "~") return resolve(home);
  if (spelling.startsWith("~/")) return resolve(home, spelling.slice(2));
  return resolve(cwd, spelling);
}

/**
 * Keys whose value is a path even when relative: pi 1.8.0's tools all use `path`; `file_path` and
 * `filePath` (as other agents spell it) are followed too, for an extension's tool or a later pi.
 */
const PATH_KEYS = new Set(["path", "file_path", "filePath"]);

/**
 * The paths a call of one of pi's own tools names, as pi opens them (`piSpelling`): every string
 * under a path key (`PATH_KEYS`), at any depth, and any other one that reads as a path, outside a
 * change's text and a search's pattern; for `read`, every spelling it may open instead
 * (`piReadVariants`). None for a command: it is read by its words (`freeToName`), as in the bridge,
 * never followed.
 */
function pathsNamed(call: GateCall, cwd: string, home: string): string[] {
  if (COMMAND_TOOLS.has(call.toolName)) return [];
  const out: string[] = [];
  walk(call.input, (k, v) => {
    if (typeof v !== "string" || TEXT_KEYS.has(k) || PATTERN_KEYS.has(k)) return;
    const p = piSpelling(v);
    if (p === null || !(PATH_KEYS.has(k) || LOOKS_PATH.test(p))) return;
    out.push(p);
    if (call.toolName === "read") out.push(...piReadVariants(piResolved(p, cwd, home)));
  });
  return out;
}

/** `path` is `root` or inside it (`strict`: inside only). */
function within(root: string, path: string, strict: boolean): boolean {
  const rel = relative(resolve(root), path);
  if (rel === "") return !strict;
  return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
}

/** A glob that could leave its folder: absolute, home-relative, or with a `..` segment. */
const globLeaves = (g: unknown): boolean =>
  typeof g === "string" && (isAbsolute(g) || g.startsWith("~") || g.split(/[\\/]/).includes(".."));

/** The paths a read tool reads, or null when one cannot be placed. */
function readPaths(name: string, args: Record<string, unknown>, cwd: string): string[] | null {
  if (name === "read") {
    // Every file it may open: a variant built on the cwd's own name can lie outside it.
    const p = piPath(args.path, cwd);
    return p ? [p, ...piReadVariants(p)] : null;
  }
  // grep, find, ls: a folder, the cwd by default; find's pattern and grep's glob are globs under it.
  if ((name === "find" && globLeaves(args.pattern)) || (name === "grep" && globLeaves(args.glob)))
    return null;
  if (args.path === undefined) return [resolve(cwd)];
  const p = piPath(args.path, cwd);
  return p ? [p] : null;
}

/**
 * The run's own folders, where the host may not read what the run user made (#501): the space's
 * HOME with the agent's folder, its memory and the shared folder. `landedIn` follows no link there.
 */
function ownFolders(req: PiPermissionInput["req"]): string[] {
  return [req.home, req.memoryDir, req.knowledgeDir].filter((d): d is string => !!d);
}

/** 6: a read tool whose every path is in the run's folders. */
function confinedRead(i: PiPermissionInput, args: Record<string, unknown>): boolean {
  const { req } = i;
  if (!READ_TOOLS.has(i.call.toolName)) return false;
  const paths = readPaths(i.call.toolName, args, req.workdir);
  const roots = [
    req.workdir,
    ...(req.extraDirs ?? []),
    req.memoryDir,
    req.knowledgeDir,
    i.skillsDir,
  ];
  const rs = roots.filter((r): r is string => !!r);
  // The space's HOME: not with a `..` after the part where it is entered, which may be a link
  // the host cannot read (asked then).
  const raw = typeof args.path === "string" ? args.path : "";
  const homeOk = (p: string): boolean =>
    !!req.home && within(req.home, p, false) && !climbsInside(raw, req.workdir, i.home, [req.home]);
  return !!paths && paths.every((p) => rs.some((r) => within(r, p, false)) || homeOk(p));
}

/** 7: an edit or write of one file strictly inside the agent's memory or the shared folder. */
function ownFoldersOnly(i: PiPermissionInput, args: Record<string, unknown>): boolean {
  const { req } = i;
  if (!WRITE_TOOLS.has(i.call.toolName)) return false;
  const roots = [req.memoryDir, req.knowledgeDir].filter((d): d is string => !!d);
  const p = piPath(args.path, req.workdir);
  return !!p && roots.some((r) => within(r, p, true));
}

function decideByRules(i: PiPermissionInput): PiDecision | null {
  const { req, call } = i;
  if (call.toolName.startsWith(APP_PREFIX))
    return { allow: false, message: "polvo's tools are answered by the run's grant" };
  if (req.purpose === "summary")
    return { allow: false, message: "a summary run does not use tools" };
  if (req.profile === "untrusted")
    return { allow: false, message: "this run may not use that tool" };
  if (req.permission !== "edit" && !READ_TOOLS.has(call.toolName))
    return {
      allow: false,
      message: "this run may read only, so it may not change files or run commands",
    };
  const control = controlNamed(i);
  if (control) return { allow: false, message: `it touches ${control}, which can start programs` };
  // Where the paths land once links are followed (#450), with the bridge's own resolver.
  const landed = landedIn(CONTROL_NAMES, pathsNamed(call, req.workdir, i.home), {
    ...req,
    home: i.home,
    // A part the host cannot see is taken as plain for a read, or a change the owner is asked
    // about; never for one nobody is asked about (a planted link there could lead anywhere).
    own: READ_TOOLS.has(call.toolName) || req.autonomy !== true ? ownFolders(req) : [],
  });
  if (landed === UNFOLLOWABLE) return { allow: false, message: `it goes through ${UNFOLLOWABLE}` };
  if (landed) return { allow: false, message: `it touches ${landed}, which can start programs` };
  const args = isRecord(call.input) ? call.input : {};
  if (confinedRead(i, args) || ownFoldersOnly(i, args)) return { allow: true, notice: false };
  return null;
}

async function decide(i: PiPermissionInput): Promise<PiDecision> {
  if (!i.ready()) return { allow: false, message: "the run is not ready for it, or is ending" };
  const ruled = decideByRules(i);
  if (ruled) return ruled;
  const { permissions, space } = i;
  if (!permissions || !space)
    return { allow: false, message: "polvo cannot ask the owner for this run" };
  const request = piPermissionRequest(i.call, i.req.workdir);
  if (i.req.autonomy === true) {
    permissions.allowed(space, i.req.runId, request);
    return { allow: true, notice: true };
  }
  const answer = await permissions.ask(space, i.req.runId, request);
  return answer.allow
    ? { allow: true, notice: false }
    : { allow: false, message: answer.message || "the owner said no" };
}

/**
 * Answers one call pi's gate sent. Never throws: an error on the way (the service, a bad input)
 * is a refusal. `notice`: the host allowed it itself and recorded that on the run.
 */
export async function decidePiPermission(i: PiPermissionInput): Promise<PiDecision> {
  try {
    return await decide(i);
  } catch (err) {
    i.log?.warn(
      { err, runId: i.req.runId, tool: i.call.toolName },
      "pi permission could not be decided",
    );
    return { allow: false, message: "polvo could not decide on this call, so it was refused" };
  }
}

/** The approval card's request: pi's tool name, canonical input, the new text of a write. */
export function piPermissionRequest(call: GateCall, workdir: string): RunPermissionRequest {
  const args = isRecord(call.input) ? call.input : { input: call.input };
  const { path, ...rest } = args;
  const input = typeof path === "string" ? { file_path: path, ...rest } : args;
  const diff =
    call.toolName === "write" && typeof path === "string" && typeof args.content === "string"
      ? { diff: { path, text: args.content } }
      : {};
  return {
    toolCallId: call.toolCallId || null,
    toolName: call.toolName,
    kind: KINDS[call.toolName] ?? "other",
    title: piToolSummary(call.toolName, args, workdir),
    input,
    ...diff,
  };
}

/** The call in a gate confirm's message, or null when it is not one. */
export function parseGateCall(message: unknown): GateCall | null {
  if (typeof message !== "string") return null;
  let v: unknown;
  try {
    v = JSON.parse(message);
  } catch {
    // ignore: not the gate's JSON, so not a call to answer
    return null;
  }
  if (!isRecord(v) || typeof v.toolName !== "string" || !v.toolName) return null;
  if (typeof v.toolCallId !== "string") return null;
  return { toolCallId: v.toolCallId, toolName: v.toolName, input: v.input };
}
