// The `permission` tool: per-call approval of a harness's OWN tools (its shell, its file tools,
// its web fetch). A harness that supports a permission-prompt tool sends every prompt it would
// have shown a person here, and the owner answers on an approval card in the thread.
//
// This supersedes architecture 7.4's "per-call approval of a harness's own shell is not possible"
// for harnesses that declare the capability.
//
// Contract (from the Claude adapter): arguments `{ tool_name, input, tool_use_id }`; the reply is
// one text block of JSON, `{"behavior":"allow","updatedInput":{...}}` or
// `{"behavior":"deny","message":"..."}`. There is no pending reply for this tool: the CLI does
// not understand a handle. The call is held open until the owner decides; at the hold limit it is
// denied and the approval is marked expired; if the run ends meanwhile the approval is cancelled.
import path from "node:path";

import type { SpaceRef } from "@polvo/kernel";
import { getSpaceSettings } from "@polvo/db";

import type { ApprovalView, EngineApprovals, RememberChoice } from "../approvals/index.js";
import { inSpace } from "../core/context.js";
import { clip } from "../core/util.js";
import type { ToolReply } from "./hold.js";
import { assertRulePattern, patternMatches, permissionSubject, rulesAllow } from "./rules.js";
import type { PermissionRuleStore } from "./rules.js";
import type { RunScope } from "./scope.js";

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

const allow = (input: Record<string, unknown>): ToolReply => ({
  text: JSON.stringify({ behavior: "allow", updatedInput: input }),
  isError: false,
});
const deny = (message: string): ToolReply => ({
  text: JSON.stringify({ behavior: "deny", message }),
  isError: false,
});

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

/** Why a request cannot be shown on a card in full, or null when it can. */
export function tooLongForCard(toolName: string, input: Record<string, unknown>): string | null {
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
  const file = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
  if (file && file.length > MAX_APPROVAL_CHARS)
    return `This path is longer than the ${MAX_APPROVAL_CHARS} characters an approval card shows in full.`;
  // Anything else is shown as its JSON: the whole of it must fit, unless it is a file tool
  // whose card names only the file (the change itself is the tool's own business).
  if (!(file && (READ_TOOLS.test(toolName) || WRITE_TOOLS.test(toolName)))) {
    const json = JSON.stringify(input);
    if (json.length > MAX_APPROVAL_CHARS)
      return `This request is ${json.length} characters long, more than the ${MAX_APPROVAL_CHARS} an approval card shows in full. Split it into smaller steps.`;
  }
  return null;
}

/** The card: what the agent wants to do and where, in plain words. */
export function describePermission(
  agentName: string,
  toolName: string,
  input: Record<string, unknown>,
  workdir: string,
): { action: string; summary: string; details: { label: string; value: string }[] } {
  const command = str(input.command);
  const file = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
  const url = str(input.url);
  const query = str(input.query);
  const where = file && outside(workdir, file) ? " outside its folder" : "";
  if (command)
    return {
      action: "Run a command",
      summary: `${agentName} wants to run: ${clip(command, 300)}`,
      details: [
        // Never cut: `ask` refuses anything longer than MAX_APPROVAL_CHARS before a card exists.
        { label: "Command", value: command },
        ...(str(input.description)
          ? [{ label: "Why", value: clip(String(input.description), 500) }]
          : []),
      ],
    };
  if (file && WRITE_TOOLS.test(toolName))
    return {
      action: "Change a file",
      summary: `${agentName} wants to change ${file}${where}`,
      details: [{ label: "File", value: file }],
    };
  if (file && READ_TOOLS.test(toolName))
    return {
      action: "Read a file",
      summary: `${agentName} wants to read ${file}${where}`,
      details: [{ label: "Path", value: file }],
    };
  if (url)
    return {
      action: "Fetch a page",
      summary: `${agentName} wants to fetch ${clip(url, 300)}`,
      details: [{ label: "URL", value: url }],
    };
  if (query && /search/i.test(toolName))
    return {
      action: "Search the web",
      summary: `${agentName} wants to search the web for "${clip(query, 200)}"`,
      details: [{ label: "Query", value: query }],
    };
  return {
    action: `Use ${toolName}`,
    summary: file
      ? `${agentName} wants to use ${toolName} on ${file}${where}`
      : `${agentName} wants to use ${toolName}`,
    details: [{ label: "Input", value: JSON.stringify(input) }],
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
}

export function createPermissionTool(deps: PermissionDeps) {
  const { approvals, rules } = deps;

  /** Serves one permission prompt. Resolves only when it is decided, expired, or the run ends. */
  async function ask(scope: RunScope, args: unknown, meta: unknown): Promise<ToolReply> {
    // A run that works without asking has no prompts to route: whatever calls this is the model,
    // and no card, and so no "always allow" rule, ever comes from it.
    if (scope.autonomous) return deny(AUTONOMOUS_NO_PROMPTS);
    const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
    const toolName = str(a.tool_name);
    const input =
      a.input && typeof a.input === "object" && !Array.isArray(a.input)
        ? (a.input as Record<string, unknown>)
        : null;
    if (!toolName || !input) return deny("Malformed permission request.");
    const m = (meta && typeof meta === "object" ? meta : {}) as Record<string, unknown>;
    const toolUseId = str(a.tool_use_id) ?? str(m["claudecode/toolUseId"]);

    const subject = permissionSubject(toolName, input);
    const known = await rules.list(scope.space);
    if (rulesAllow(known, { workspaceId: scope.workspaceId, toolName, subject }, ruleChain(scope)))
      return allow(input);
    if (scope.signal.aborted) return deny("The run is ending.");
    const tooLong = tooLongForCard(toolName, input);
    if (tooLong) return deny(tooLong);

    const settings = await inSpace(scope.space, (db) => getSpaceSettings(db));
    // The hold limit is the approval's lifetime: past it the CLI would give up on the call.
    const expiresInMs = Math.max(1, Math.min(settings.chatApprovalMinutes * 60_000, scope.holdMs));
    const card = describePermission(scope.agentName, toolName, input, scope.workdir);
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
      return deny("The run ended before this was decided.");
    if (!decided) {
      await approvals.sweep(scope.space);
      return deny("No one approved this in time.");
    }
    if (decided.status === "approved") {
      const used = await approvals.consume(scope.space, approval.id, {
        tool: PERMISSION_TOOL,
        runId: scope.runId,
      });
      return used ? allow(input) : deny("That approval was already used.");
    }
    if (decided.status === "denied") return deny("The owner said no.");
    if (decided.status === "expired") return deny("No one approved this in time.");
    return deny("The request was cancelled.");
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

  return { ask, remember, check };
}

export type PermissionTool = ReturnType<typeof createPermissionTool>;
