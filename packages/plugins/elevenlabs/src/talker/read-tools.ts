// The agent's read tools on a call (voice calls plan §5, ticket 11). Beside the screen tools and
// `ask_agent`, the talker is offered the tools the agent is granted that change nothing (effect
// `read`, such as `search_web`), and runs them itself, server-side, through the kernel's
// `Tools.invokeForCall`: the host resolves the grants, checks the effect and runs the same
// pipeline as any tool call (redaction, budget, an audit row naming the call). They never go back
// through ElevenLabs.
//
//   - Fixed for the call. The set is resolved once, when the call starts, and capped at
//     MAX_READ_TOOLS (`search_web` first) to keep the fast model's prompt small. A name the
//     talker uses itself is never offered twice.
//   - Caps. At most MAX_READ_CALLS_PER_CALL read tool calls on a call; past it the model is told
//     plainly and nothing runs. (Tool rounds per turn: `rounds.ts`.)
//   - Once per turn. A retried turn (same turn key) gets the first answer of the same call: the
//     model writes fresh call ids on every attempt, so a call is known by its turn key, tool name
//     and arguments.
//   - The answer is the pipeline's text (redacted there, outside content already wrapped as
//     untrusted), masked again here and cut to MAX_TOOL_RESULT_CHARS. A file tool's answer is
//     fitted to that budget by `file-tools.ts` itself, before it is fenced, and not cut here.
//   - Slow tools. A round's tools that take longer than READ_TOOL_TIMEOUT_MS are left for the
//     turn (`rounds.ts` says SLOW_TOOL_LINE); a late result is dropped.
//   - The file tools (`file-tools.ts`: list_files, read_file, search_files) are offered after them
//     when the agent has a folder to read, and run here the same way, on the same budget, through
//     the kernel's `AgentFiles` instead of `invokeForCall`.
import { clip } from "@polvo/base";
import { sha256Hex } from "@polvo/base/node";
import { Redact, Tools, type FastModelTool, type ToolOutcome } from "@polvo/kernel";

import type { Scope } from "../scope.js";
import type { CallState } from "./call.js";
import { FILE_TOOL_NAMES, resolveFileTools, runFileTool } from "./file-tools.js";
import { argsOf } from "./tools.js";

/** The most of the agent's read tools offered on a call (the file tools come on top). */
export const MAX_READ_TOOLS = 12;
/** Offered first when the agent is granted it. */
export const PREFERRED_READ_TOOL = "search_web";
/** The most read tool calls run on one call. */
export const MAX_READ_CALLS_PER_CALL = 40;
/** The longest tool result the model is handed; the rest is cut. */
export const MAX_TOOL_RESULT_CHARS = 6_000;
/** How long a round's read tools may take before the turn goes on without them. */
export const READ_TOOL_TIMEOUT_MS = 10_000;

/** Said first, when the model calls a read tool without having said anything (a fixed line). */
export const LOOKUP_LINE = "Let me look that up.";
/** Said when a round's read tools took too long; the turn ends there. */
export const SLOW_TOOL_LINE =
  "That is taking longer than it should, so I'll leave it for now. Ask me again in a moment.";
export const TOO_MANY_READS_LINE = `This did not run: ${MAX_READ_CALLS_PER_CALL} tool calls have been made on this call, the most for one call. Tell the owner that plainly, and offer to hand it off with ask_agent.`;
const READ_UNAVAILABLE =
  "This tool cannot run on this call. Tell the owner in one short sentence, and carry on.";

/** Read answers kept per call, newest last: a retry comes within seconds. */
const ANSWERS_KEPT = 64;

/** A tool's answer as the model reads it. */
export type ReadAnswer = string;

/**
 * The read tools the talker may offer on this call: the agent's own (none without a call session
 * or `Tools`), then the file tools when the agent has a folder to read.
 */
export async function resolveReadTools(
  s: Scope,
  call: CallState,
  reserved: ReadonlySet<string>,
): Promise<FastModelTool[]> {
  const [own, files] = await Promise.all([hostReadTools(s, call, reserved), resolveFileTools(s, call)]);
  return [...own, ...files];
}

async function hostReadTools(s: Scope, call: CallState, reserved: ReadonlySet<string>): Promise<FastModelTool[]> {
  const { sessionId, userId, agentId } = call.live;
  const tools = s.ctx.services.maybe(Tools);
  if (!tools || !sessionId || !userId) return [];
  try {
    const all = (await tools.readToolsFor(call.space, agentId)).filter(
      (t) => !reserved.has(t.name) && !FILE_TOOL_NAMES.has(t.name),
    );
    const first = all.filter((t) => t.name === PREFERRED_READ_TOOL);
    return [...first, ...all.filter((t) => t.name !== PREFERRED_READ_TOOL)].slice(0, MAX_READ_TOOLS);
  } catch (err) {
    s.ctx.log.warn({ err, agentId }, "elevenlabs: the agent's read tools could not be listed; the call goes on without them");
    return [];
  }
}

const cut = (text: string) =>
  text.length > MAX_TOOL_RESULT_CHARS ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n\n(The rest was cut.)` : text;

/** What the model hears for an outcome, masked and cut. */
function answerOf(s: Scope, outcome: ToolOutcome): ReadAnswer {
  let text: string;
  if (outcome.status === "ok") text = outcome.text;
  else if (outcome.status === "refused") text = `The tool did not run: ${outcome.message}`;
  else if (outcome.status === "error") text = `The tool failed: ${outcome.message}`;
  // Not expected: the host refuses what would need an OK on a call. Never waited on.
  else text = "This needs the owner's OK, which cannot be asked on a call. Offer to hand it off instead.";
  const redactor = s.ctx.services.maybe(Redact);
  return cut(redactor ? redactor.redact(text) : text);
}

/** Runs one read tool call for the turn, at most once per turn key, tool and arguments. */
export function runReadTool(
  s: Scope,
  call: CallState,
  turnKey: string,
  c: { name: string; arguments: string },
): Promise<ReadAnswer> {
  const args = argsOf(c.arguments);
  const key = `${turnKey}:${sha256Hex(JSON.stringify([c.name, args])).slice(0, 16)}`;
  const known = call.reads.answers.get(key);
  if (known) return known;
  const p = start(s, call, key, c.name, args);
  call.reads.answers.set(key, p);
  if (call.reads.answers.size > ANSWERS_KEPT) call.reads.answers.delete(call.reads.answers.keys().next().value!);
  return p;
}

async function start(
  s: Scope,
  call: CallState,
  key: string,
  name: string,
  input: Record<string, unknown>,
): Promise<ReadAnswer> {
  const { sessionId, userId, agentId, conversationId } = call.live;
  if (FILE_TOOL_NAMES.has(name)) {
    if (call.reads.count >= MAX_READ_CALLS_PER_CALL) return TOO_MANY_READS_LINE;
    call.reads.count++;
    // Fitted to the budget before it is fenced (file-tools.ts): cut here, a fence would lose its end.
    return await runFileTool(s, call, name, input, MAX_TOOL_RESULT_CHARS);
  }
  const tools = s.ctx.services.maybe(Tools);
  if (!tools || !sessionId || !userId) return READ_UNAVAILABLE;
  if (call.reads.count >= MAX_READ_CALLS_PER_CALL) return TOO_MANY_READS_LINE;
  call.reads.count++;
  call.done.push(`used ${name}${typeof input.query === "string" ? ` for "${clip(input.query, 80)}"` : ""}`);
  try {
    const outcome = await tools.invokeForCall(call.space, {
      tool: name,
      input,
      userId,
      agentId,
      callSessionId: sessionId,
      idempotencyKey: `call:${conversationId}:${key}`,
    });
    return answerOf(s, outcome);
  } catch (err) {
    s.ctx.log.warn({ err, agentId, tool: name }, "elevenlabs: a read tool from a call did not run");
    return READ_UNAVAILABLE;
  }
}
