// `session/request_permission` → the answer (design §4.3). The host answers every request itself,
// in a fixed order: polvo's own tools are gated by polvo's tool pipeline; summary and untrusted
// runs refuse everything; a read run refuses changes and commands; anything naming a control file
// is refused; a file change wholly inside the agent's own memory folder is allowed (agent memory
// design 2.6); an unasked run allows and records it; otherwise the owner is asked through the
// `RunPermissions` service, and without it the answer is no.
//
// Options are picked by `kind` only, never by id, and an "always" option is never chosen: polvo
// keeps its own rules, the agent must not keep one.
import { isAbsolute, relative, resolve, sep } from "node:path";

import { clip, isRecord } from "@polvo/base";
import type { RunPermissionRequest, RunRequest } from "@polvo/kernel";

import { mergeView, toolView, type EventState } from "./events.js";
import type { AcpPluginOptions, AcpProfile, ToolCallView } from "./profile.js";

/** Kinds that change something: a read run refuses them. */
const CHANGING_KINDS = new Set(["edit", "delete", "move", "execute"]);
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

type Decision = { allow: true; notice: boolean } | { allow: false; message: string };

/**
 * Whether the host may allow without asking (design §4.4). The engine's gate (`req.autonomy`), or
 * for an agent with no model-proxy route the plugin's `auto` setting, and then only for a run
 * with its own low-power user. Where the plugin declares `ownLoginAutonomy`, the engine's gate is
 * asked for `auto` too (`approvalsAskGate`), so only its answer counts: the two never disagree.
 */
export function unasked(req: RunRequest, o: AcpPluginOptions, profile: AcpProfile): boolean {
  if (req.purpose === "summary" || req.profile === "untrusted" || req.permission !== "edit")
    return false;
  if (req.autonomy === true) return true;
  if (o.ownLoginAutonomy === true) return false;
  return o.approvals === "auto" && !profile.proxyEnv && req.runAs != null && req.runAs.uid !== 0;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when `text` names `name` as a path segment: `.codex`, `a/.codex/x`, `"rm -rf .codex"`. */
function namesPath(text: string, name: string): boolean {
  const bare = name.replace(/\/+$/, "");
  return new RegExp(`(^|[\\\\/\\s"'=:(\`])${escape(bare)}($|[\\\\/\\s"';)\`])`).test(text);
}

/** Every string a request carries that could be a path or a command. */
function stringsOf(view: ToolCallView, input: Record<string, unknown>): string[] {
  const out: string[] = [view.title];
  for (const l of view.locations ?? []) out.push(l.path);
  if (view.diff) out.push(view.diff.path);
  for (const source of [view.rawInput ?? {}, input])
    for (const v of Object.values(source)) {
      if (typeof v === "string") out.push(v);
      else if (Array.isArray(v)) out.push(...v.filter((x): x is string => typeof x === "string"));
    }
  return out;
}

/** File changes an agent with `unaskedWrites` makes without a request; anything else it asks about. */
const UNASKED_KINDS = new Set(["edit", "delete", "move"]);

/** The paths a reported call changes: its locations, its diff, the profile's own path fields. */
function pathsOf(profile: AcpProfile, view: ToolCallView): string[] {
  const out = (view.locations ?? []).map((l) => l.path);
  if (view.diff) out.push(view.diff.path);
  out.push(...(profile.unaskedWrites?.paths?.(view) ?? []));
  return out;
}

/**
 * What is wrong with a tool call an agent that writes without asking reported (`unaskedWrites`),
 * or null: a file change whose path names a control file, or one that changes something in a read
 * run (review H2). Paths only, of the kinds it does not ask about: never the new content, a
 * summary, a command or a search (review N1); commands are asked, so the bridge checks those.
 */
export function unaskedCallProblem(profile: AcpProfile, req: RunRequest, view: ToolCallView): string | null {
  if (!profile.unaskedWrites || profile.appTool(view)) return null;
  if (req.permission === "read" && CHANGING_KINDS.has(view.kind)) return "it changed something in a read-only run";
  if (!UNASKED_KINDS.has(view.kind)) return null;
  const paths = pathsOf(profile, view);
  const hit = profile.controlFiles.find((n) => paths.some((s) => namesPath(s, n)));
  return hit ? `it touched ${hit}, which can start programs` : null;
}

/** The control file a request names, or null (design §4.3 step 4: a string check, nothing more). */
function controlFileNamed(i: BridgeInput, view: ToolCallView, input: Record<string, unknown>): string | null {
  const names = [...i.profile.controlFiles, ...ALWAYS_CONTROL];
  for (const s of stringsOf(view, input)) {
    if (s.includes(i.req.runDir)) return "polvo's run folder";
    const hit = names.find((n) => namesPath(s, n));
    if (hit) return hit;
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
 * Paths a request's raw input names besides its locations: string fields whose key reads as a path
 * (`file_path`, `Path`, `destination`, not `file_text`), and the keys of a `changes` map (a patch over many files).
 * Each must be inside too, so a call whose locations list only some of its files is still asked.
 */
function rawPaths(raw: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(raw)) {
    if (k === "changes" && isRecord(v)) out.push(...Object.keys(v));
    else if (/path|file|dest|target|source/i.test(k) && !/text|content/i.test(k)) {
      if (typeof v === "string") out.push(v);
      else if (Array.isArray(v)) out.push(...v.filter((x): x is string => typeof x === "string"));
    }
  }
  return out;
}

/**
 * Whether a file change touches only the agent's own folders (agent memory design 2.6): an edit or
 * delete, not a polvo tool, whose every path is inside `req.memoryDir` or the space's shared
 * folder `req.knowledgeDir` (design 3.1). A lexical check: paths are
 * resolved against the session's cwd (`req.workdir`) with `..` folded, nothing read from the disk
 * (this layer never touches it), so a link inside the folder is not followed. The memory link in
 * the checkout (`.polvo/memory/<agent>/`) is not mapped: the request does not carry the agent's
 * slug, so such a path is asked as before. Null `memoryDir` and `knowledgeDir` (an untrusted
 * run): never.
 */
function ownFoldersOnly(i: BridgeInput, view: ToolCallView, request: RunPermissionRequest): boolean {
  if (!ROOTED_KINDS.has(view.kind) || i.profile.appTool(view)) return false;
  const roots = [i.req.memoryDir, i.req.knowledgeDir].filter((d): d is string => !!d);
  const paths = [...pathsOf(i.profile, view), ...rawPaths(view.rawInput ?? {}), ...rawPaths(request.input)];
  return insideAny(paths, roots, i.req.workdir);
}

function decideByRules(i: BridgeInput, view: ToolCallView, request: RunPermissionRequest): Decision | null {
  const { req, profile } = i;
  const app = profile.appTool(view);
  if (app && req.mcp?.tools.includes(app)) return { allow: true, notice: false };
  if (req.purpose === "summary") return { allow: false, message: "a summary run does not use tools" };
  if (req.profile === "untrusted") return { allow: false, message: "this run may not use that tool" };
  if (req.permission === "read" && CHANGING_KINDS.has(view.kind))
    return { allow: false, message: "this run may read only, so it may not change files or run commands" };
  const control = controlFileNamed(i, view, request.input);
  if (control) return { allow: false, message: `it touches ${control}, which can start programs` };
  if (ownFoldersOnly(i, view, request)) return { allow: true, notice: false };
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
  return answer.allow ? { allow: true, notice: false } : { allow: false, message: answer.message || "the owner said no" };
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
  const raw = isRecord(i.params.toolCall) ? i.params.toolCall : {};
  const id = typeof raw.toolCallId === "string" ? raw.toolCallId : "";
  const view = mergeView(toolView(i.state, id), raw);
  const request = permissionRequest(i.profile, view);
  const decision = await decide(i, view, request);
  const allowed = decision.allow && options.some((o) => o.kind === "allow_once");
  if (decision.allow && allowed && decision.notice) {
    const { permissions, space } = i.options;
    permissions!.allowed(space!, i.req.runId, request);
  }
  if (!allowed) {
    const why = decision.allow ? "the agent offered no one-time approval" : decision.message;
    i.state.deniedLast = clip(`polvo refused ${view.title || request.toolName}: ${why}`, 300);
  }
  return answerFor(options, allowed);
}
