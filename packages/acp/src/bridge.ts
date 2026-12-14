// `session/request_permission` → the answer (design §4.3). The host answers every request itself,
// in a fixed order: polvo's own tools are gated by polvo's tool pipeline; summary and untrusted
// runs refuse everything; a read run refuses changes and commands; anything naming a control file
// is refused, and so is a path that lands in one once resolved (#446); a file change wholly inside the agent's own memory folder is allowed (agent memory
// design 2.6); an unasked run allows and records it; otherwise the owner is asked through the
// `RunPermissions` service, and without it the answer is no.
//
// Options are picked by `kind` only, never by id, and an "always" option is never chosen: polvo
// keeps its own rules, the agent must not keep one.
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { isRecord } from "@polvo/base";
import { isAuxiliaryPurpose, type RunPermissionRequest, type RunRequest } from "@polvo/kernel";

import { mergeView, toolView, type EventState } from "./events.js";
import { COMMAND_KEY, SHELL, placedWords } from "./placed.js";
import type { AcpPluginOptions, AcpProfile, ToolCallView } from "./profile.js";
import { argvOutsideText, readOnlyArgv, readOnlyCommand, wordsOutsideText } from "./read-only.js";
import { SKILLS_IN_ROOT, acpSkillsRoot } from "./skills.js";

/** Kinds that change something: a read run refuses them. */
const CHANGING_KINDS = new Set(["edit", "delete", "move", "execute"]);
/** Kinds that only read a file or look in a folder. */
const READING_KINDS = new Set(["read", "search"]);

/**
 * Where the agent's staged skills are (`<root>/.agents/skills`) when `view` only reads: a read
 * there names `.agents` and is not a control file (#505). Nothing for a call that changes or runs.
 */
function skillsRead(i: BridgeInput, view: ToolCallView): string[] {
  if (!READING_KINDS.has(view.kind)) return [];
  try {
    const root = acpSkillsRoot(i.req, i.profile);
    return root ? [join(root, SKILLS_IN_ROOT)] : [];
  } catch {
    // ignore: skills that cannot be staged are none here; the run's own setup reports it
    return [];
  }
}
/** Never approved whatever the profile says: Claude's settings folder. */
const ALWAYS_CONTROL = [".claude/"];

export interface BridgeInput {
  params: Record<string, unknown>;
  state: EventState;
  profile: AcpProfile;
  req: RunRequest;
  options: AcpPluginOptions;
  /**
   * False before hardening finished and after the run failed or was cancelled: then every request
   * is refused, `auto` or not (review L2). Absent: ready (tests of the order alone).
   */
  ready?: () => boolean;
}

type Decision =
  | { allow: true; notice: boolean }
  | { allow: false; message: string; rule?: string; matchedText?: string; by?: "owner" };
type GuardMatch = { hit: string; matchedText?: string };

/**
 * Whether the host may allow without asking (design §4.4). The engine's gate (`req.autonomy`), or
 * for an agent with no model-proxy route the plugin's `auto` setting, and then only for a run
 * with its own low-power user. Where the plugin declares `ownLoginAutonomy`, the engine's gate is
 * asked for `auto` too (`approvalsAskGate`), so only its answer counts: the two never disagree.
 */
export function unasked(req: RunRequest, o: AcpPluginOptions, profile: AcpProfile): boolean {
  if (isAuxiliaryPurpose(req.purpose) || req.profile === "untrusted" || req.permission !== "edit")
    return false;
  if (req.autonomy === true) return true;
  if (o.ownLoginAutonomy === true) return false;
  return o.approvals === "auto" && !profile.proxyEnv && req.runAs != null && req.runAs.uid !== 0;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * True when `text` names `name` as a path segment: `.codex`, `a/.codex/x`, `"rm -rf .codex"`. In
 * any case: macOS's default file system takes `.CODEX` for the same folder.
 */
function namesPath(text: string, name: string): boolean {
  const bare = name.replace(/\/+$/, "");
  return new RegExp(`(^|[\\\\/\\s"'=:(\`])${escape(bare)}($|[\\\\/\\s"';)\`])`, "i").test(text);
}

/** How deep, and over how many values, the walks below look before they give up (and fail closed). */
const WALK_MAX_DEPTH = 32;
const WALK_MAX_NODES = 20_000;

/**
 * Visits every value under `root`, at any depth, with the key it sits under (an array's items take
 * the array's key; an object's keys are visited as strings too, under the key `""`). False when the
 * walk stopped at its bounds before seeing everything.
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

/** The request's own tool call, as the agent sent it. */
const rawCall = (i: BridgeInput): Record<string, unknown> =>
  isRecord(i.params.toolCall) ? i.params.toolCall : {};

/**
 * Words a key ends in when its value is text, never a path or a command: `file_text`, `newText`,
 * `content`, `old_string`, `description`, Codex's `reason`. Only the end counts (review F1):
 * `output_body_file` and `diffPath` name files. Not `pattern` nor `query`: a glob names paths.
 */
const TEXT_END = /(text|contents?|string|body|summary|description|title|reason|message)$/i;
/** A key whose value is text: `TEXT_END`, or one of the profile's own text keys (#365). */
const textKey = (profile: AcpProfile, key: string): boolean => TEXT_END.test(key) || !!profile.textKeys?.includes(key);
/** Keys that end in a patch or a diff: a one-line value under one is a path (review F1). */
const PATCH_END = /(patch|diff)$/i;
/**
 * A value that is a patch, not a path (review F1): under a key naming a patch or a diff anywhere
 * (`unified_diff`, `patch_text`), over more than one line or starting with a header.
 */
const isPatch = (key: string, v: string): boolean =>
  /patch|diff/i.test(key) && (v.includes("\n") || /^(@@|\*\*\* |--- |\+\+\+ |diff --git )/.test(v));

/** Where a string of a request sits: its title, a path the view names, or the key it is under. */
const TITLE = "#title";
const VIEW_PATH = "#path";

/**
 * Every string a request carries that names a path or a command, at any depth (review S1, B1), with
 * where it sits: its title, locations and diff paths; every object key (under `""`); the file
 * headers and move targets of a patch; every other string value except text (`textKey`), so a
 * change whose text mentions a control file is not refused for it. Commands (`command`,
 * `CommandLine`) and their folder are kept. Null when a walk hit its bounds before seeing
 * everything.
 */
function stringsOf(profile: AcpProfile, view: ToolCallView, input: Record<string, unknown>, raw: unknown): { key: string; s: string }[] | null {
  const out: { key: string; s: string }[] = [{ key: TITLE, s: view.title }];
  const viewPaths = [...(view.locations ?? []).map((l) => l.path), ...(view.diff ? [view.diff.path] : []), ...(view.diffPaths ?? [])];
  out.push(...viewPaths.map((s) => ({ key: VIEW_PATH, s })));
  for (const source of [view.rawInput ?? {}, input, raw]) {
    const whole = walk(source, (k, v) => {
      if (typeof v !== "string") return;
      if (k === "") out.push({ key: k, s: v });
      else if (isPatch(k, v)) out.push(...patchPaths(v).names.map((s) => ({ key: k, s })));
      else if (!textKey(profile, k)) out.push({ key: k, s: v });
    });
    if (!whole) return null;
  }
  return out;
}

/** File changes an agent with `unaskedWrites` makes without a request; anything else it asks about. */
const UNASKED_KINDS = new Set(["edit", "delete", "move"]);

/** The paths a reported call changes: its locations, its diff, the profile's own path fields. */
function pathsOf(profile: AcpProfile, view: ToolCallView): string[] {
  const out = (view.locations ?? []).map((l) => l.path);
  if (view.diff) out.push(view.diff.path);
  out.push(...(view.diffPaths ?? []));
  out.push(...(profile.unaskedWrites?.paths?.(view) ?? []));
  return out;
}

/**
 * What is wrong with a tool call an agent that writes without asking reported (`unaskedWrites`),
 * or null: a file change whose path names a control file (the profile's, or Claude's settings
 * folder, as for a request), or one that changes something in a read
 * run (review H2). Paths only, of the kinds it does not ask about: never the new content, a
 * summary, a command or a search (review N1); commands are asked, so the bridge checks those.
 */
export function unaskedCallProblem(profile: AcpProfile, req: RunRequest, view: ToolCallView): string | null {
  if (!profile.unaskedWrites || profile.appTool(view)) return null;
  if ((req.permission === "read" || isAuxiliaryPurpose(req.purpose)) && CHANGING_KINDS.has(view.kind)) return "it changed something in a read-only run";
  if (!UNASKED_KINDS.has(view.kind)) return null;
  const paths = pathsOf(profile, view);
  const names = [...profile.controlFiles, ...ALWAYS_CONTROL];
  const hit = names.find((n) => paths.some((s) => namesPath(s, n)));
  const landed = hit ?? landedIn(names, paths, { ...req, home: homeOf(profile, req) ?? req.home })?.hit;
  if (landed === UNFOLLOWABLE) return `it went through ${UNFOLLOWABLE}`;
  return landed ? `it touched ${landed}, which can start programs` : null;
}

/**
 * A command call whose command fields are read as words, not as text: the values of its command
 * fields as the agent sent them (a string, an argv's words and their joined form, which the
 * profile's `describe` may show), whether its title quotes the command, and the words the
 * control-file check reads instead (`named`). A command that only reads (#365) names nothing; any
 * other names its words outside a known text option's value (#387, `wordsOutsideText`), so a
 * comment's body may name a control file but a path it writes may not. Every command field of its
 * raw input (`COMMAND_KEY`) must split whole: a string or a shell's script as a line, any other
 * argv by its words as the program receives them, never joined and parsed again. Null when one
 * does not, or there is no command field (a title alone is never taken for one).
 */
function commandCall(view: ToolCallView): { commands: Set<string>; title: boolean; named: string[] } | null {
  if (view.kind !== "execute") return null;
  const fields = Object.entries(view.rawInput ?? {}).filter(([k]) => COMMAND_KEY.test(k));
  if (fields.length === 0) return null;
  const commands = new Set<string>();
  const named: string[] = [];
  // What the title may quote for each field: the string, a shell's script, or the words joined.
  const shown: string[] = [];
  const line = (l: string): boolean => {
    if (readOnlyCommand(l)) return true;
    const words = wordsOutsideText(l);
    if (words) named.push(...words);
    return !!words;
  };
  for (const [, v] of fields) {
    if (typeof v === "string") {
      if (!line(v)) return null;
      shown.push(v);
      commands.add(v);
    } else if (Array.isArray(v) && v.length > 0 && v.every((x): x is string => typeof x === "string")) {
      const viaShell = v.length === 3 && SHELL.test(v[0]!) && /^-l?c$/.test(v[1]!);
      const words = viaShell || readOnlyArgv(v) ? [] : argvOutsideText(v);
      if ((viaShell && !line(v[2]!)) || !words) return null;
      named.push(...words);
      shown.push(viaShell ? v[2]! : v.join(" "));
      for (const x of v) commands.add(x);
      commands.add(v.join(" "));
    } else return null;
  }
  return { commands, title: shown.some((l) => view.title.includes(l)), named };
}

/**
 * The folders of the run's own folder a call may read (`AcpProfile.readableInRun`, #548): only the
 * `read` tool, on a file whose path lands in one of them with every link followed. No command
 * reads there, whatever it is: a shell's own reading cannot be judged by its words.
 */
function runReadable(i: BridgeInput, view: ToolCallView): string[] {
  if (view.kind !== "read") return [];
  try {
    return i.profile.readableInRun?.(i.req) ?? [];
  } catch {
    // ignore: a profile that cannot say reads nothing in the run's folder
    return [];
  }
}

/** `path`, resolved with its links followed (`landsAt`), lies in one of `roots` (as written or resolved). */
function landsInAny(path: string, roots: string[], req: Pick<RunRequest, "workdir" | "home">): boolean {
  const real = roots.flatMap((r) => [r, realOr(r)]);
  return readingsOf(path, req.workdir, req.home).every((at) => at !== null && real.some((r) => atOrInside(r, at)));
}

/**
 * Every path in `texts` that starts at the run's folder (to the text's end) lands in `roots`, with
 * `..` and links resolved. The texts are a `read` tool's path values (#548).
 */
function namesOnlyReadable(i: BridgeInput, texts: string[], roots: string[]): boolean {
  if (roots.length === 0) return false;
  const start = i.req.runDir;
  return texts.every((t) => {
    for (let at = t.indexOf(start); at >= 0; at = t.indexOf(start, at + start.length)) if (!landsInAny(t.slice(at), roots, { ...i.req, home: runHome(i) ?? i.req.home })) return false;
    return true;
  });
}

/**
 * The HOME a run's commands and file tools see: the profile's own (`homes`), else the request's env,
 * else the request's `home`. Null when none says (a `~` then cannot be placed).
 */
function homeOf(profile: AcpProfile, req: RunRequest): string | null {
  try {
    return profile.homes(req).env.HOME ?? req.env?.HOME ?? req.home ?? null;
  } catch {
    // ignore: a profile that cannot say has no home to expand
    return null;
  }
}

const runHome = (i: BridgeInput): string | null => homeOf(i.profile, i.req);

/** Kinds that change a file: their control-file check reads paths, not a title (#365). */
const FILE_KINDS = new Set(["edit", "delete", "move"]);

/**
 * The control file a request names, or null (design §4.3 step 4: a string check, nothing more).
 * Polvo's run folder is refused wherever it is named. A command whose fields split whole
 * (`commandCall`) is read by its words, not its text: the command fields, and its title when that
 * quotes the command, are skipped, and its words outside a text option's value are read instead
 * (#365, #387). The title of a file change that names its paths elsewhere (`rootedPaths`) is
 * skipped too, since its paths decide. Skipped by where a string sits, never by its value alone.
 */
function controlFileNamed(i: BridgeInput, view: ToolCallView, request: RunPermissionRequest): GuardMatch | null {
  const names = [...i.profile.controlFiles, ...ALWAYS_CONTROL];
  const strings = stringsOf(i.profile, view, request.input, rawCall(i));
  // A request too big or too deep to read whole is refused, as if it named a control file.
  if (!strings) return { hit: "more than polvo can read" };
  const command = commandCall(view);
  const pathsNamed = FILE_KINDS.has(view.kind) && !!rootedPaths(i, view, request)?.some((p) => p !== "");
  const skills = skillsRead(i, view);
  const readable = runReadable(i, view);
  // The skills folder as written, absolute or from the workdir; a path that resolves into it whole.
  const spellings = skills.flatMap((m) => [m, relative(i.req.workdir, m)]);
  const unmasked = (s: string): string =>
    skills.some((m) => !s.includes("\0") && !/\s/.test(s) && atOrInside(m, resolve(i.req.workdir, s)))
      ? ""
      : spellings.reduce((t, m) => t.split(m).join(""), s);
  // A command's path words, placed (#556): one that lands in the run's folder is refused like the literal path.
  const placed = placedWords(view, i.req.workdir, runHome(i), i.req.runDir).placed.find((p) => p.includes(i.req.runDir));
  if (placed) return { hit: "polvo's run folder", matchedText: placed };
  const skipped = (key: string, s: string): boolean =>
    key === TITLE ? pathsNamed || !!command?.title : !!command && COMMAND_KEY.test(key) && command.commands.has(s);
  for (const { key, s } of [...strings, ...(command?.named ?? []).map((s) => ({ key: "", s }))]) {
    const quotes = skipped(key, s);
    if (s.includes(i.req.runDir)) {
      // The `read` tool's path is judged by where it lands; anything else naming the folder is refused.
      const fine = view.kind === "read" && namesOnlyReadable(i, [s], readable);
      if (!fine) return { hit: "polvo's run folder", matchedText: s };
    }
    if (quotes) continue;
    const hit = names.find((n) => namesPath(unmasked(s), n));
    if (hit) return { hit, matchedText: s };
  }
  return null;
}

/** File changes allowed without asking when every path is inside an allowed root. Never `move`. */
const ROOTED_KINDS = new Set(["edit", "delete"]);

/** `path` lies strictly inside `root`, both resolved (`..` folded): never `root` itself or a sibling. */
function insideRoot(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Every path, resolved against `cwd`, lies strictly inside one of `roots`; false for none. */
function insideAny(paths: string[], roots: string[], cwd: string): boolean {
  if (paths.length === 0 || roots.length === 0) return false;
  const rs = roots.map((r) => resolve(r));
  return paths.every((p) => p !== "" && rs.some((r) => insideRoot(r, resolve(cwd, p))));
}

/**
 * Keys whose value names a file: `file_path`, `Path`, `uri`, `destination`, `move_path`, `to`, and
 * `patch_file`, `diffPath`, `output_body_file`; not when the key ends in a text word (`TEXT_END`).
 */
const PATH_KEY = /path|file|dir|dest|target|source|uri|location|move|rename|^(to|from)$/i;
/** Keys that name where a file goes: a move or rename, never allowed unasked (review S1). */
const MOVE_KEY = /move|rename|dest|^to$|^new_?(path|name|file)/i;
/** A string that reads as a path wherever it sits: absolute, home-relative, or a `file:` URI. */
const LOOKS_PATH = /^(\/|~|file:)/i;

/** apply_patch's file headers: `*** Update File: x`, `*** Move to: y`. */
const APPLY_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/;
const APPLY_MOVE = /^\*\*\* Move to: (.+)$/;
/** A unified hunk's range: `@@ -1,3 +1,4 @@` (a missing count is 1). */
const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
/** Git's own header lines that name a file. */
const GIT_FILE = /^(?:diff --git|Index:|(rename|copy) (?:from|to)) (.+)$/;

/**
 * What a patch names, read off its headers only, never its changed lines (review B1). `paths`: the
 * files, the `a/` `b/` prefixes kept (such a path is resolved against the cwd, so it is asked
 * unless it is literally inside). `names`: `paths` and, for the control-file check, every other
 * line of a unified diff that is not a changed or context line (a header of a format not read
 * here). `moves`: a move or rename anywhere.
 *
 * An apply_patch (`*** Begin Patch`) has only `*** ` headers. In a unified diff a `--- `/`+++ ` line
 * is a header when it is half of a `---` then `+++` pair, or outside a hunk; inside a hunk, counted
 * by its `@@` range, a lone one is a removed `-- ` or added `++ ` line.
 */
function patchPaths(text: string): { paths: string[]; names: string[]; moves: boolean } {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const paths: string[] = [];
  const names: string[] = [];
  let moves = false;
  const file = (name: string) => {
    const n = name.split("\t")[0]!.trim();
    if (n !== "/dev/null") paths.push(n);
  };
  if (lines.some((l) => /^\*\*\* Begin Patch/.test(l) || APPLY_FILE.test(l))) {
    for (const line of lines) {
      const at = APPLY_FILE.exec(line) ?? APPLY_MOVE.exec(line);
      if (at) file(at[1]!);
      if (APPLY_MOVE.test(line)) moves = true;
    }
    return { paths, names: paths, moves };
  }
  const body = hunkLines(lines);
  lines.forEach((line, n) => {
    if (body.has(n) || HUNK.test(line)) return;
    const header = /^(?:\+\+\+|---) (.*)$/.exec(line);
    const git = GIT_FILE.exec(line);
    if (header) file(header[1]!);
    else if (git) {
      file(git[2]!);
      if (git[1] === "rename") moves = true;
    } else if (!/^[-+ \\]/.test(line) && line !== "") names.push(line);
  });
  return { paths, names: [...paths, ...names], moves };
}

/** Line `n` is half of a `--- x` then `+++ y` pair: a unified diff's file header. */
const headerPair = (lines: string[], n: number): boolean =>
  (lines[n]!.startsWith("--- ") && !!lines[n + 1]?.startsWith("+++ ")) ||
  (lines[n]!.startsWith("+++ ") && !!lines[n - 1]?.startsWith("--- "));

/** The indexes of a unified diff's changed and context lines, counted by each `@@` range. */
function hunkLines(lines: string[]): Set<number> {
  const body = new Set<number>();
  let oldLeft = 0;
  let newLeft = 0;
  lines.forEach((line, n) => {
    const range = HUNK.exec(line);
    if (range) {
      oldLeft = Number(range[1] ?? 1);
      newLeft = Number(range[2] ?? 1);
      return;
    }
    const c = line[0] ?? " ";
    if ((oldLeft <= 0 && newLeft <= 0) || !" -+\\".includes(c) || headerPair(lines, n)) {
      oldLeft = newLeft = 0;
      return;
    }
    body.add(n);
    if (c === " " || c === "-") oldLeft--;
    if (c === " " || c === "+") newLeft--;
  });
  return body;
}

/** A path as the rule compares it: a `file:` URI as its path; "" (never inside) for anything else odd. */
function asPath(s: string): string {
  if (s.includes("\0")) return "";
  if (/^file:/i.test(s)) {
    try {
      return fileURLToPath(s);
    } catch {
      // ignore: a `file:` URI with a host or a bad escape is not a path here, so it is never inside
      return "";
    }
  }
  // Another scheme, a home-relative path or a Windows drive: nothing this rule can resolve.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.startsWith("~") || /^[a-z]:[\\/]/i.test(s)) return "";
  return s;
}

/**
 * Every path a request names, from its locations, every diff, and its raw input and the request's
 * input walked at any depth (review S1, F1): strings under a path-like key unless it ends in a text
 * word, a one-line value under a patch key, the headers of a patch, every key of a `changes` map
 * (a patch over many files), any other object key that looks like a path, and any other string
 * outside text that looks like one. A boolean or a number names no file. "" for something
 * path-like this rule cannot resolve (another URI scheme, a location with no path, a walk that hit
 * its bounds), which is never inside. Null when the request moves or renames a file anywhere (a
 * move key set to anything but null, false, 0 or ""): never allowed unasked.
 */
function rootedPaths(i: BridgeInput, view: ToolCallView, request: RunPermissionRequest): string[] | null {
  const named = namedPaths(i, view, request);
  return named.moves ? null : named.paths.map(asPath);
}

/**
 * Every path `rootedPaths` reads, as the request writes it (`asPath` not applied, so a `~` path or
 * a `file:` URI is still itself), and whether the request moves or renames a file anywhere.
 */
function namedPaths(i: BridgeInput, view: ToolCallView, request: RunPermissionRequest): { paths: string[]; moves: boolean } {
  const raw = rawCall(i);
  const out = pathsOf(i.profile, view);
  let moves = false;
  const collect = (source: unknown) => {
    const whole = walk(source, (key, v) => {
      if (v === null || v === undefined || v === "" || v === false || v === 0) return;
      // An object's key: a path when it looks like one; every key of a `changes` map (`changesKeys`).
      if (key === "") {
        if (typeof v === "string" && LOOKS_PATH.test(v)) out.push(v);
        return;
      }
      const text = textKey(i.profile, key);
      if (MOVE_KEY.test(key) && !text) moves = true;
      if (typeof v !== "string") return;
      if (isPatch(key, v)) {
        const named = patchPaths(v);
        if (named.moves) moves = true;
        out.push(...named.paths);
      } else if (!text && (PATH_KEY.test(key) || PATCH_END.test(key) || LOOKS_PATH.test(v))) out.push(v);
    });
    if (!whole) out.push("");
    out.push(...changesKeys(source));
  };
  for (const source of [view.rawInput ?? {}, request.input]) collect(source);
  // The request's own tool call: every location must name a path (or a `file:` URI).
  collect({ content: raw.content, rawInput: raw.rawInput ?? raw.raw_input });
  if (Array.isArray(raw.locations))
    for (const l of raw.locations) {
      const at = isRecord(l) ? (typeof l.path === "string" ? l.path : l.uri) : undefined;
      out.push(typeof at === "string" ? at : "");
    }
  return { paths: out, moves };
}

/** The keys of every `changes` map under `source`, at any depth: each is a file the patch touches. */
function changesKeys(source: unknown): string[] {
  const out: string[] = [];
  const whole = walk(source, () => {});
  if (!whole) return [""];
  const go = (v: unknown, depth: number) => {
    if (depth > WALK_MAX_DEPTH) return;
    if (Array.isArray(v)) v.forEach((x) => go(x, depth + 1));
    else if (isRecord(v))
      for (const [k, x] of Object.entries(v)) {
        if (k === "changes" && isRecord(x)) out.push(...Object.keys(x));
        go(x, depth + 1);
      }
  };
  go(source, 0);
  return out;
}

/** Links followed in one path before polvo gives up, as Linux does (`ELOOP`). */
const LINK_MAX_HOPS = 40;

/** What `landsAt` reads of the disk: `lstat` and `readlink`, so a test can stand in a folder it may not read. */
export interface LinkReader {
  lstat(path: string): { isSymbolicLink(): boolean };
  readlink(path: string): string;
}

const DISK: LinkReader = { lstat: lstatSync, readlink: (p) => readlinkSync(p) };

/**
 * Where `path` lands once resolved (#446): against `cwd` (`~` against `home`), each part in turn
 * as the kernel walks it on open, so a link is followed before a `..` after it, and the last part
 * too, so a write to a link writes where it points. What does not exist yet is kept as written,
 * until a `..` pops back to a folder that exists: links are followed again from there, so
 * `nope/../link` counts as `link` (the kernel would fail; a tool that folds `..` first would not).
 * Null when polvo cannot follow it: a loop or too many links, a folder it may not read.
 */
export function landsAt(path: string, cwd: string, home: string, disk: LinkReader = DISK): string | null {
  const whole = path === "~" || path.startsWith("~/") ? `${home}/${path.slice(1)}` : isAbsolute(path) ? path : `${cwd}/${path}`;
  const todo = whole.split("/");
  let at = "/";
  let hops = 0;
  let missing = false;
  // Whether `p` is there to walk through: false where it is missing, null where polvo cannot tell.
  const exists = (p: string): boolean | null => {
    try {
      disk.lstat(p);
      return true;
    } catch (err) {
      const code = isRecord(err) ? err.code : undefined;
      // ENOTDIR: a file in the way, so the write fails there; nothing past it exists either.
      return code === "ENOENT" || code === "ENOTDIR" ? false : null;
    }
  };
  while (todo.length > 0) {
    const part = todo.shift()!;
    if (part === "" || part === ".") continue;
    if (part === "..") {
      at = dirname(at);
      if (missing) {
        const back = exists(at);
        if (back === null) return null;
        missing = !back;
      }
      continue;
    }
    const next = join(at, part);
    let link: string | null = null;
    if (!missing)
      try {
        if (disk.lstat(next).isSymbolicLink()) link = disk.readlink(next);
      } catch (err) {
        const code = isRecord(err) ? err.code : undefined;
        if (code !== "ENOENT" && code !== "ENOTDIR") return null;
        missing = true;
      }
    if (link === null) {
      at = next;
      continue;
    }
    if (++hops > LINK_MAX_HOPS) return null;
    todo.unshift(...link.split("/"));
    if (isAbsolute(link)) at = "/";
  }
  return at;
}

/**
 * The two places `path` may land (review of #446): as the kernel walks it (`landsAt`), and as a
 * tool that folds `..` in the string before it opens the file (Node's `path.resolve`) would, its
 * links then followed. Null for either when polvo cannot follow it.
 */
function readingsOf(path: string, cwd: string, home: string): (string | null)[] {
  const folded = path === "~" || path.startsWith("~/") ? resolve(home, `.${path.slice(1)}`) : resolve(cwd, path);
  return [landsAt(path, cwd, home), landsAt(folded, cwd, home)];
}

/** `s` as a path `landsAt` can follow: a `~` or `~/` path as is, a `file:` URI's path; else null. */
function followable(s: string): string | null {
  if (s === "~" || s.startsWith("~/")) return s.includes("\0") ? null : s;
  const p = asPath(s);
  return p === "" ? null : p;
}

/** What `landedIn` says of a path it cannot follow. */
export const UNFOLLOWABLE = "a path polvo cannot follow";

/** `path` is `root` or lies inside it. */
const atOrInside = (root: string, path: string): boolean => path === root || insideRoot(root, path);

/**
 * The control file one of `paths` lands in once resolved (`readingsOf`, both readings): through a link, a `..` or a
 * `~`; "polvo's run folder"; `UNFOLLOWABLE` for one it cannot follow; or null. Paths only, never a
 * change's text (#446). The lexical check (`controlFileNamed`) has read the paths as written
 * already, so one this cannot resolve (another URI scheme, a Windows drive) is left to it.
 * Exported for the gates that do not go through this bridge (pi, #450): `req` is only where paths
 * resolve from (`workdir`, `~` against `home`) and the run folder that is refused. `readable`:
 * folders whose files are never taken for control files (the staged skills, #505): only for a call
 * that reads.
 */
export function landedIn(
  names: string[],
  paths: string[],
  req: Pick<RunRequest, "workdir" | "home" | "runDir"> & { readable?: string[]; runReadable?: string[] },
): GuardMatch | null {
  const runDirs = [req.runDir, realOr(req.runDir)];
  const readable = req.readable ?? [];
  const inRun = (req.runReadable ?? []).flatMap((d) => [d, realOr(d)]);
  for (const s of new Set(paths)) {
    // A path with a variable is whatever the tool expands it to: not followable.
    if (s.includes("$")) return { hit: UNFOLLOWABLE, matchedText: s };
    const p = followable(s);
    if (p === null) continue;
    for (const real of readingsOf(p, req.workdir, req.home)) {
      if (real === null) return { hit: UNFOLLOWABLE, matchedText: s };
      const matchedText = `${s} -> ${real}`;
      if (runDirs.some((d) => atOrInside(d, real))) {
        // The agent's own saved output in the run's folder, read and never changed (#548).
        if (inRun.some((d) => atOrInside(d, real))) continue;
        return { hit: "polvo's run folder", matchedText };
      }
      // The agent's own skills are read where polvo staged them, whose path names `.agents`.
      if (readable.some((d) => atOrInside(d, real))) continue;
      const hit = names.find((n) => namesPath(real, n));
      if (hit) return { hit, matchedText };
    }
  }
  return null;
}

/** `path` with its links followed, or itself when that fails. */
function realOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    // ignore: a run folder that cannot be resolved is compared as written
    return path;
  }
}

/**
 * Whether a file change touches only the agent's own folders (agent memory design 2.6): an edit or
 * delete, not a polvo tool, whose every path is inside `req.memoryDir` or the space's shared
 * folder `req.knowledgeDir` (design 3.1). Fails closed (review S1): every path the request names,
 * at any depth, must be inside, a move or rename anywhere is asked, and so is anything path-like
 * that cannot be resolved. Two checks, both needed: each path as written, resolved against the
 * session's cwd (`req.workdir`) with `..` folded, is inside a folder as written; and where it
 * lands (`readingsOf`, both readings, links followed) is inside where one of the folders lands
 * (#449), so a link in the folder to a file of the checkout is asked, and a folder under a linked
 * path still holds its own files. A path polvo cannot follow is asked. The memory link in the
 * checkout (`.polvo/memory/<agent>/`) is not mapped: the request does not carry the agent's slug,
 * so such a path is asked as before. Null `memoryDir` and `knowledgeDir` (an untrusted run): never.
 */
function ownFoldersOnly(i: BridgeInput, view: ToolCallView, request: RunPermissionRequest): boolean {
  if (!ROOTED_KINDS.has(view.kind) || i.profile.appTool(view)) return false;
  const { workdir } = i.req;
  const home = runHome(i) ?? i.req.home;
  const roots = [i.req.memoryDir, i.req.knowledgeDir].filter((d): d is string => !!d);
  if (roots.length === 0) return false;
  const paths = rootedPaths(i, view, request);
  if (paths === null || !insideAny(paths, roots, workdir)) return false;
  const landed = roots.map((r) => landsAt(r, workdir, home)).filter((r): r is string => r !== null);
  return paths.every((p) => readingsOf(p, workdir, home).every((at) => at !== null && landed.some((r) => insideRoot(r, at))));
}

/**
 * A read or a search wholly inside the agent's staged skills: allowed without a card (#505). Fails
 * closed as `ownFoldersOnly` does: every path is placed, and where it lands (links followed) is inside.
 */
function ownSkillsRead(i: BridgeInput, view: ToolCallView, request: RunPermissionRequest): boolean {
  const roots = skillsRead(i, view);
  const paths = rootedPaths(i, view, request);
  if (roots.length === 0 || i.profile.appTool(view) || paths === null || paths.length === 0 || paths.some((p) => p === "")) return false;
  const { workdir } = i.req;
  const home = runHome(i) ?? i.req.home;
  return paths.every((p) => readingsOf(p, workdir, home).every((at) => at !== null && roots.some((r) => atOrInside(r, at))));
}

function guardDecision({ hit, matchedText }: GuardMatch): Decision {
  const message = hit === UNFOLLOWABLE ? `it goes through ${hit}` : `it touches ${hit}, which can start programs`;
  return { allow: false, message, rule: hit, matchedText };
}

function decideByRules(i: BridgeInput, view: ToolCallView, request: RunPermissionRequest): Decision | null {
  const { req, profile } = i;
  const app = profile.appTool(view);
  if (app && req.mcp?.tools.includes(app)) return { allow: true, notice: false };
  if (isAuxiliaryPurpose(req.purpose)) return { allow: false, rule: "summary", message: "a summary or compact run does not use tools" };
  if (req.profile === "untrusted") return { allow: false, rule: "untrusted", message: "this run may not use that tool" };
  if (req.permission === "read" && CHANGING_KINDS.has(view.kind))
    return { allow: false, rule: "read_only", message: "this run may read only, so it may not change files or run commands" };
  // A trusted Sandcrab run is limited by the sandbox and the authority mount, not by reading the
  // command. Summary, untrusted and read-only above still refuse. Other runs keep these checks.
  if (req.trustedSandbox !== true) {
    const control = controlFileNamed(i, view, request);
    if (control) return guardDecision(control);
    // A path word with a variable, a glob or `$(…)` in it, or a relative one after a `cd`, cannot be placed:
    // a card when asked, else refused.
    if (placedWords(view, req.workdir, runHome(i), req.runDir).unplaced && unasked(req, i.options, profile))
      return { allow: false, rule: "unplaceable_path", message: "a path in it has an expansion polvo cannot read" };
    // A command is read by its words (`commandCall`); every other request by where its paths land.
    const landed = view.kind === "execute" ? null : landedIn([...profile.controlFiles, ...ALWAYS_CONTROL], namedPaths(i, view, request).paths, { ...req, home: runHome(i) ?? req.home, readable: skillsRead(i, view), runReadable: runReadable(i, view) });
    if (landed) return guardDecision(landed);
  }
  if (ownFoldersOnly(i, view, request) || ownSkillsRead(i, view, request)) return { allow: true, notice: false };
  return null;
}

async function decide(i: BridgeInput, view: ToolCallView, request: RunPermissionRequest): Promise<Decision> {
  if (i.ready && !i.ready()) return { allow: false, message: "the run is not ready for it, or is ending" };
  const ruled = decideByRules(i, view, request);
  if (ruled) return ruled;
  const { permissions, space } = i.options;
  if (!permissions || !space) return { allow: false, message: "polvo cannot ask the owner for this run" };
  if (unasked(i.req, i.options, i.profile)) return { allow: true, notice: true };
  const answer = await permissions.ask(space, i.req.runId, request);
  return answer.allow
    ? { allow: true, notice: false }
    : { allow: false, message: answer.message || "the owner said no", by: "owner" };
}

/** The card's request: a stable tool name, canonical input, the diff when the agent sent one. */
export function permissionRequest(profile: AcpProfile, view: ToolCallView): RunPermissionRequest {
  const { toolName, input } = profile.describe(view);
  return {
    toolCallId: view.toolCallId || null,
    toolName,
    kind: view.kind,
    title: view.title,
    input,
    ...(view.diff ? { diff: { path: view.diff.path, text: view.diff.newText } } : {}),
  };
}

interface Option {
  optionId: string;
  kind: string;
}

const optionsOf = (params: Record<string, unknown>): Option[] =>
  Array.isArray(params.options)
    ? params.options.flatMap((o) =>
        isRecord(o) && typeof o.optionId === "string" && typeof o.kind === "string"
          ? [{ optionId: o.optionId, kind: o.kind }]
          : [],
      )
    : [];

/** The answer for `allow`, by option kind only. No `allow_once` offered: a refusal instead. */
export function answerFor(options: Option[], allow: boolean): Record<string, unknown> {
  const pickKind = (kind: string) => options.find((o) => o.kind === kind);
  const chosen = (allow ? pickKind("allow_once") : undefined) ?? pickKind("reject_once");
  return chosen
    ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
    : { outcome: { outcome: "cancelled" } };
}

/**
 * Answers one `session/request_permission`. Never throws: a throw on the way (a profile's
 * `describe` or `appTool`, the service) is a refusal, never an allow without its notice (review L5).
 */
export async function answerPermission(i: BridgeInput): Promise<Record<string, unknown>> {
  const options = optionsOf(i.params);
  try {
    return await answerRequest(i, options);
  } catch (err) {
    i.options.log.warn({ err, runId: i.req.runId }, "acp permission request refused: it could not be decided");
    i.state.deniedLast = "polvo refused a request it could not read";
    return answerFor(options, false);
  }
}

async function answerRequest(i: BridgeInput, options: Option[]): Promise<Record<string, unknown>> {
  const raw = i.params.toolCall;
  const id = isRecord(raw) && typeof raw.toolCallId === "string" ? raw.toolCallId : "";
  const view = mergeView(toolView(i.state, id), isRecord(raw) ? raw : {});
  let request: RunPermissionRequest;
  try {
    if (!view.toolCallId) throw new Error("permission request has no tool call id");
    request = permissionRequest(i.profile, view);
  } catch (err) {
    const { log } = i.options;
    const reason = "polvo refused a request it could not read";
    log.warn({ err, runId: i.req.runId }, reason);
    recordGuardRefusal(i,
      { toolName: view.name || view.kind, toolCallId: view.toolCallId || null },
      { allow: false, message: reason, rule: "unparseable_request" },
    );
    i.state.deniedLast = reason;
    return answerFor(options, false);
  }
  const decision = await decide(i, view, request);
  const allowed = decision.allow && options.some((o) => o.kind === "allow_once");
  if (decision.allow && allowed && decision.notice) {
    const { permissions, space } = i.options;
    permissions!.allowed(space!, i.req.runId, request);
  }
  const answered = answerFor(options, allowed);
  if (!allowed) {
    const why = decision.allow ? "the agent offered no one-time approval" : decision.message;
    if (!decision.allow) recordGuardRefusal(i, request, decision);
    const layer = !decision.allow && decision.by === "owner" ? "owner" : "polvo";
    const who = layer === "owner" ? "the owner refused" : "polvo refused";
    // Whole: it becomes the turn's result text, which the engine redacts and only then cuts.
    i.state.deniedLast = `${who} ${view.title || request.toolName}: ${why}`;
    return { ...answered, _meta: { polvo: { layer, reason: why } } };
  }
  return answered;
}

function recordGuardRefusal(
  i: BridgeInput,
  { toolName, toolCallId }: Pick<RunPermissionRequest, "toolName" | "toolCallId">,
  { message, rule, matchedText }: Extract<Decision, { allow: false }>,
): void {
  const { permissions, space } = i.options;
  if (space && rule) permissions?.refused?.(space, i.req.runId, {
    toolName, toolCallId, reason: message, rule, matchedText,
  });
}
