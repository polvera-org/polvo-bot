// The `permission` tool: per-call approval of a harness's OWN tools (its shell, its file tools,
// its web fetch). A harness that supports a permission-prompt tool sends every prompt it would
// have shown a person here, and the owner answers on an approval card in the thread.
//
// This supersedes architecture 7.4's "per-call approval of a harness's own shell is not possible"
// for harnesses that declare the capability.
//
// Two ways in, one way through (`askRequest`): the MCP tool below, for the Claude CLI, and the
// `RunPermissions` service (`createRunPermissions`), for a duplex (ACP) harness whose adapter
// answers its agent itself. Both hand over a `RunPermissionRequest`.
//
// Contract (from the Claude adapter): arguments `{ tool_name, input, tool_use_id }`; the reply is
// one text block of JSON, `{"behavior":"allow","updatedInput":{...}}` or
// `{"behavior":"deny","message":"..."}`. There is no pending reply for this tool: the CLI does
// not understand a handle. The call is held open until the owner decides; at the hold limit it is
// denied and the approval is marked expired; if the run ends meanwhile the approval is cancelled.
import path from "node:path";

import { clip, isRecord } from "@polvo/base";
import type {
  Logger,
  RunPermissionRequest,
  RunPermissionsService,
  SpaceRef,
} from "@polvo/kernel";
import { getSpaceSettings } from "@polvo/db";

import type { ApprovalView, EngineApprovals, RememberChoice } from "../approvals/index.js";
import type { SecretRedactor } from "../redact/index.js";
import type { ToolReply } from "./hold.js";
import { assertRulePattern, patternMatches, permissionSubject, rulesAllow } from "./rules.js";
import type { PermissionRuleStore } from "./rules.js";
import type { RunScope, ScopeRegistry } from "./scope.js";

export const PERMISSION_TOOL = "permission";

/** The `permission` tool's answer to a run that works without asking. */
export const AUTONOMOUS_NO_PROMPTS =
  "This run works without asking, so it cannot ask the owner for permission. Do the work within what it may already do.";

export interface PermissionBinding {
  toolName: string;
  input: Record<string, unknown>;
  toolUseId: string | null;
  /** What an "always allow" rule would match. */
  subject: string;
  agentId: string;
  workspaceId: string | null;
}

/** The owner's (or a rule's) answer to one permission request. */
export interface PermissionAnswer {
  allow: boolean;
  message: string;
}

type Redact = (text: string) => string;

/** What a card is drawn from: a permission request, or the part of one that matters to the card. */
export type PermissionRequestView = Pick<RunPermissionRequest, "toolName" | "input"> &
  Partial<Pick<RunPermissionRequest, "kind" | "title" | "diff">>;

export interface PermissionCard {
  action: string;
  summary: string;
  details: { label: string; value: string }[];
}

const allow = (input: Record<string, unknown>): ToolReply => ({
  text: JSON.stringify({ behavior: "allow", updatedInput: input }),
  isError: false,
});
const deny = (message: string): ToolReply => ({
  text: JSON.stringify({ behavior: "deny", message }),
  isError: false,
});
const no = (message: string): PermissionAnswer => ({ allow: false, message });

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function outside(workdir: string, target: string): boolean {
  const abs = path.resolve(workdir, target);
  const rel = path.relative(workdir, abs);
  return rel.startsWith("..") || path.isAbsolute(rel);
}

/**
 * The most an approval card shows in full (S-08). A request whose command, URL, query or input
 * is longer is refused before a card is made: the owner must see everything they approve.
 */
export const MAX_APPROVAL_CHARS = 2000;

const READ_TOOLS = /^(read|glob|grep|ls|notebookread)$/i;
const WRITE_TOOLS = /^(write|edit|multiedit|notebookedit)$/i;
/** ACP tool kinds (`RunPermissionRequest.kind`) that act on one file. */
const READ_KINDS = new Set(["read", "search"]);
const CHANGE_KINDS = new Set(["edit", "delete", "move"]);

const fileOf = (input: Record<string, unknown>): string | null =>
  str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);

/** A file tool, by its ACP kind or, for Claude's shape (no kind), by its name. */
const fileTool = (r: PermissionRequestView): boolean =>
  READ_KINDS.has(r.kind ?? "") ||
  CHANGE_KINDS.has(r.kind ?? "") ||
  READ_TOOLS.test(r.toolName) ||
  WRITE_TOOLS.test(r.toolName);

/** Why a request cannot be shown on a card in full, or null when it can. */
export function tooLongForCard(request: PermissionRequestView): string | null {
  const { input } = request;
  const command = str(input.command);
  if (command)
    return command.length > MAX_APPROVAL_CHARS
      ? `This command is ${command.length} characters long, more than the ${MAX_APPROVAL_CHARS} an approval card shows in full. Write it to a script file in the folder and run that instead.`
      : null;
  for (const key of ["url", "query"] as const) {
    const v = str(input[key]);
    if (v && v.length > MAX_APPROVAL_CHARS)
      return `This ${key} is ${v.length} characters long, more than the ${MAX_APPROVAL_CHARS} an approval card shows in full. Use a shorter one.`;
  }
  const file = fileOf(input) ?? str(request.diff?.path);
  if (file && file.length > MAX_APPROVAL_CHARS)
    return `This path is longer than the ${MAX_APPROVAL_CHARS} characters an approval card shows in full.`;
  // Anything else is shown as its JSON: the whole of it must fit, unless it is a file tool
  // whose card names only the file (the change itself is the tool's own business).
  if (!(file && fileTool(request))) {
    const json = JSON.stringify(input);
    if (json.length > MAX_APPROVAL_CHARS)
      return `This request is ${json.length} characters long, more than the ${MAX_APPROVAL_CHARS} an approval card shows in full. Split it into smaller steps.`;
  }
  return null;
}

/**
 * The cards a request can get, each null when the request lacks what it shows. Agent text is
 * redacted whole before any cut (`clip(redact(…))`): a cut first can split a secret so its shape
 * no longer matches. The approval and the run log redact the uncut values again.
 */
function cardsFor(agentName: string, r: PermissionRequestView, workdir: string, redact: Redact) {
  const { input } = r;
  const command = str(input.command);
  const file = fileOf(input) ?? str(r.diff?.path);
  const url = str(input.url);
  const query = str(input.query);
  const where = file && outside(workdir, file) ? " outside its folder" : "";
  const why = str(input.description);
  return {
    run: (): PermissionCard | null =>
      command
        ? {
            action: "Run a command",
            summary: `${agentName} wants to run: ${clip(redact(command), 300)}`,
            details: [
              // Never cut: `askRequest` refuses anything longer than MAX_APPROVAL_CHARS before a card exists.
              { label: "Command", value: command },
              ...(why ? [{ label: "Why", value: clip(redact(why), 500) }] : []),
            ],
          }
        : null,
    change: (): PermissionCard | null =>
      file
        ? {
            action: "Change a file",
            summary: `${agentName} wants to change ${file}${where}`,
            details: [{ label: "File", value: file }],
          }
        : null,
    read: (): PermissionCard | null =>
      file
        ? {
            action: "Read a file",
            summary: `${agentName} wants to read ${file}${where}`,
            details: [{ label: "Path", value: file }],
          }
        : null,
    fetch: (): PermissionCard | null =>
      url
        ? {
            action: "Fetch a page",
            summary: `${agentName} wants to fetch ${clip(redact(url), 300)}`,
            details: [{ label: "URL", value: url }],
          }
        : null,
    search: (): PermissionCard | null =>
      query
        ? {
            action: "Search the web",
            summary: `${agentName} wants to search the web for "${clip(redact(query), 200)}"`,
            details: [{ label: "Query", value: query }],
          }
        : null,
    use: (): PermissionCard => {
      const name = r.title ? clip(redact(r.title), 200) : r.toolName;
      return {
        action: `Use ${name}`,
        summary: file
          ? `${agentName} wants to use ${name} on ${file}${where}`
          : `${agentName} wants to use ${name}`,
        details: [{ label: "Input", value: JSON.stringify(input) }],
      };
    },
  };
}

/** The card an ACP kind names, when the request carries what that card shows. */
function byKind(kind: string, c: ReturnType<typeof cardsFor>): PermissionCard | null {
  if (kind === "execute") return c.run();
  if (CHANGE_KINDS.has(kind)) return c.change();
  if (READ_KINDS.has(kind)) return c.read();
  if (kind === "fetch") return c.fetch();
  return null;
}

/**
 * The card: what the agent wants to do and where, in plain words. An ACP request's `kind` decides
 * first; Claude's shape has none, so its tool name and input keys do, as they always did.
 */
export function describePermission(
  agentName: string,
  request: PermissionRequestView,
  workdir: string,
  redact: Redact,
): PermissionCard {
  const c = cardsFor(agentName, request, workdir, redact);
  const file = fileOf(request.input);
  const card =
    byKind(request.kind ?? "", c) ??
    c.run() ??
    (file && WRITE_TOOLS.test(request.toolName) ? c.change() : null) ??
    (file && READ_TOOLS.test(request.toolName) ? c.read() : null) ??
    c.fetch() ??
    (/search/i.test(request.toolName) ? c.search() : null) ??
    c.use();
  if (!request.diff) return card;
  return {
    ...card,
    details: [...card.details, { label: "Change", value: clip(redact(request.diff.text), MAX_APPROVAL_CHARS) }],
  };
}

/**
 * The Claude CLI's permission prompt (`{ tool_name, input, tool_use_id }`, the tool use id also in
 * `_meta`) as a request; null when it is not one. Claude's shape has no kind and no title.
 */
export function parseClaudeRequest(args: unknown, meta: unknown): RunPermissionRequest | null {
  const a: Record<string, unknown> = isRecord(args) ? args : {};
  const toolName = str(a.tool_name);
  const input = isRecord(a.input) ? a.input : null;
  if (!toolName || !input) return null;
  const m: Record<string, unknown> = isRecord(meta) ? meta : {};
  return {
    toolCallId: str(a.tool_use_id) ?? str(m["claudecode/toolUseId"]),
    toolName,
    kind: "other",
    title: "",
    input,
  };
}

/** Every agent whose rules must agree for this run (see `rulesAllow`); null when unknown. */
export function ruleChain(
  scope: Pick<RunScope, "agentId" | "parentRunId" | "callerAgentIds">,
): string[] | null {
  if (scope.parentRunId === null) return [scope.agentId];
  return scope.callerAgentIds ? [...scope.callerAgentIds, scope.agentId] : null;
}

export interface PermissionDeps {
  approvals: EngineApprovals;
  rules: PermissionRuleStore;
  /** For a card's text, redacted before it is cut. */
  redactor: SecretRedactor;
}

type GuardRefusal = Parameters<NonNullable<RunPermissionsService["refused"]>>[2];

function recordRefusal(scope: RunScope, redactor: SecretRedactor, refusal: GuardRefusal): string | undefined {
  const rule = refusal.rule === undefined ? undefined : redactor.redact(refusal.rule);
  scope.log.append({
    type: "notice",
    code: "guard_refused",
    message: clip(redactor.redact(refusal.reason), 300),
    toolName: redactor.redact(refusal.toolName),
    ...(refusal.toolCallId ? { toolCallId: refusal.toolCallId } : {}),
    ...(rule !== undefined ? { rule } : {}),
    ...(refusal.matchedText !== undefined
      ? { matchedText: clip(redactor.redact(refusal.matchedText), 400) }
      : {}),
  });
  return rule;
}

/**
 * Asks the owner, or a stored rule, about one request of a live run: rules, then the card, then
 * the held wait, then consume-once. Resolves only when it is decided, expired, or the run ends.
 */
async function askRequest(
  deps: PermissionDeps,
  scope: RunScope,
  request: RunPermissionRequest,
): Promise<PermissionAnswer> {
  const { approvals, rules } = deps;
  // A run that works without asking has no prompts to route: whatever asks is the model, and no
  // card, and so no "always allow" rule, ever comes from it.
  const refused = (reason: string, rule: string, matchedText?: string) => {
    recordRefusal(scope, deps.redactor, { ...request, reason, rule, matchedText });
    return no(reason);
  };
  if (scope.autonomous) return refused(AUTONOMOUS_NO_PROMPTS, "autonomous_no_prompts");
  const { toolName, input } = request;
  const toolUseId = request.toolCallId;

  const subject = permissionSubject(toolName, input);
  const known = await rules.list(scope.space);
  if (rulesAllow(known, { workspaceId: scope.workspaceId, toolName, subject }, ruleChain(scope)))
    return { allow: true, message: "An allow rule covers this." };
  if (scope.signal.aborted) return no("The run is ending.");
  const tooLong = tooLongForCard(request);
  if (tooLong) return refused(tooLong, "too_long_for_card", subject);

  const settings = await getSpaceSettings(scope.space);
  // The hold limit is the approval's lifetime: past it the harness would give up on the call.
  const expiresInMs = Math.max(1, Math.min(settings.chatApprovalMinutes * 60_000, scope.holdMs));
  const card = describePermission(scope.agentName, request, scope.workdir, (t) => deps.redactor.redact(t));
  const binding: PermissionBinding = {
    toolName,
    input,
    toolUseId,
    subject,
    agentId: scope.agentId,
    workspaceId: scope.workspaceId,
  };
  const approval = await approvals.requestForRun(
    scope.space,
    {
      origin: scope.origin,
      tool: PERMISSION_TOOL,
      ...(toolUseId ? { toolCallId: toolUseId } : {}),
      sessionId: scope.sessionId,
      agentId: scope.agentId,
      ...card,
      binding,
      expiresInMs,
    },
    { runId: scope.runId, threadId: scope.threadId },
  );
  scope.log.append({
    type: "approval.requested",
    approvalId: approval.id,
    ...(toolUseId ? { toolCallId: toolUseId } : {}),
    action: approval.action,
    summary: approval.summary,
    ...(approval.details ? { details: approval.details } : {}),
    expiresAt: approval.expiresAt,
  });

  scope.watchdog.pause();
  let decided: Awaited<ReturnType<EngineApprovals["wait"]>>;
  try {
    decided = await approvals.wait(scope.space, approval.id, {
      timeoutMs: expiresInMs + 2000,
      signal: scope.signal,
    });
  } finally {
    scope.watchdog.resume();
  }
  // The run ended while the call was held: the run's own ending cancels the approval.
  if (scope.signal.aborted && (!decided || decided.status === "cancelled"))
    return no("The run ended before this was decided.");
  if (!decided) {
    await approvals.sweep(scope.space);
    return no("No one approved this in time.");
  }
  if (decided.status === "approved") {
    const used = await approvals.consume(scope.space, approval.id, {
      tool: PERMISSION_TOOL,
      runId: scope.runId,
    });
    return used
      ? { allow: true, message: "The owner allowed this." }
      : no("That approval was already used.");
  }
  if (decided.status === "denied") return no("The owner said no.");
  if (decided.status === "expired") return no("No one approved this in time.");
  return no("The request was cancelled.");
}

export function createPermissionTool(deps: PermissionDeps) {
  const { rules } = deps;

  /** Serves one permission prompt of the Claude CLI, in its shape. Resolves as `askRequest` does. */
  async function ask(scope: RunScope, args: unknown, meta: unknown): Promise<ToolReply> {
    const request = parseClaudeRequest(args, meta);
    if (!request) return deny(scope.autonomous ? AUTONOMOUS_NO_PROMPTS : "Malformed permission request.");
    const answer = await askRequest(deps, scope, request);
    return answer.allow ? allow(request.input) : deny(answer.message);
  }

  /** Throws when "always allow" asks for a rule this approval cannot become. Runs before the decision is stored. */
  function check(approval: ApprovalView, choice: RememberChoice): void {
    if (approval.tool !== PERMISSION_TOOL)
      throw new Error('Only a permission request can be "always allowed".');
    const b = approval.binding as PermissionBinding | null;
    if (!b || typeof b.toolName !== "string" || typeof b.subject !== "string")
      throw new Error("This request cannot become a rule.");
    if (choice.pattern === undefined) return;
    assertRulePattern(choice.pattern);
    // A rule made from a card must cover what the card showed, and nothing unrelated.
    if (!patternMatches(choice.pattern, b.subject))
      throw new Error("The pattern does not match what was approved.");
  }

  /** "Always allow" from the card: turns the approved request into a rule. */
  async function remember(
    space: SpaceRef,
    approval: ApprovalView,
    choice: RememberChoice,
  ): Promise<void> {
    if (approval.tool !== PERMISSION_TOOL) return;
    check(approval, choice);
    const b = approval.binding as PermissionBinding;
    // "Here" means this workspace. A scratch session has none, so the rule is the agent's.
    const scope = choice.scope === "workspace" && b.workspaceId ? "workspace" : "agent";
    await rules.add(space, {
      scope,
      agentId: scope === "agent" ? b.agentId : null,
      workspaceId: scope === "workspace" ? b.workspaceId : null,
      toolName: b.toolName,
      pattern: choice.pattern ?? b.subject,
      createdBy: approval.decidedBy ?? "",
    });
  }

  return {
    ask,
    askRequest: (scope: RunScope, request: RunPermissionRequest) => askRequest(deps, scope, request),
    remember,
    check,
  };
}

export type PermissionTool = ReturnType<typeof createPermissionTool>;

/**
 * The `RunPermissions` service (design 4.1): a duplex harness's adapter asks here about its
 * agent's permission requests, through the same `askRequest` as the MCP tool. An unknown or
 * ended run, or one of another space, is refused; nothing here ever rejects.
 */
export function createRunPermissions(deps: {
  scopes: Pick<ScopeRegistry, "byRun">;
  permission: Pick<PermissionTool, "askRequest">;
  redactor: SecretRedactor;
  log: Logger;
}): RunPermissionsService {
  const { scopes, permission, redactor, log } = deps;
  const redact = (text: string) => redactor.redact(text);
  const live = (space: SpaceRef, runId: string): RunScope | null => {
    const scope = scopes.byRun(runId);
    return scope && scope.space.id === space.id ? scope : null;
  };
  return {
    async ask(space, runId, request) {
      const scope = live(space, runId);
      if (!scope) return no("That run is not running.");
      try {
        return await permission.askRequest(scope, request);
      } catch (err) {
        log.error({ err }, "permission request failed");
        return no("The app could not ask the owner.");
      }
    },
    refused(space, runId, refusal) {
      const scope = live(space, runId);
      if (!scope) return;
      try {
        const rule = recordRefusal(scope, redactor, refusal);
        log.warn({ spaceId: space.id, runId, toolName: redact(refusal.toolName), rule }, "run guard refused a tool call");
      } catch (err) {
        log.error({ err }, "guard refusal notice failed");
      }
    },
    allowed(space, runId, request) {
      const scope = live(space, runId);
      if (!scope) return;
      try {
        // Redacted whole before the cut; the run's log redacts it again, like every run event.
        const card = describePermission(scope.agentName, request, scope.workdir, redact);
        scope.log.append({
          type: "notice",
          code: "auto_approved",
          message: `${card.action}: ${clip(redact(card.summary), 300)}`,
          // The call it allowed, so the app shows it on that call's row.
          ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}),
        });
      } catch (err) {
        log.error({ err }, "auto-approval notice failed");
      }
    },
  };
}
