// ElevenLabs' request to the voice route, read (voice calls plan §6, ported from the spike's
// `apps/brain/src/talker.mjs`). ElevenLabs sends the OpenAI Responses shape: `model`, `stream`,
// `input`, `max_output_tokens`, `temperature` and `tools`, and nothing that names the call (the call
// is the `X-Conversation-Id` header). Only `input` matters to the talker: the model, its settings and
// its tools are fixed by Polvo, so the body's are not read.
//
// `input` becomes chat messages for the fast model. Anything not recognised is skipped. The model
// refuses a tool result without its call, or a call without a result, so both are mended.
import { isRecord } from "@polvo/base";
import type { FastModelMessage, FastModelToolCall } from "@polvo/kernel";

/** What the page sends as a user message when handed-off work came back and the agent is quiet. */
export const POLVO_DONE = "[[polvo-done]]";
/** What the model reads in its place: nobody spoke. */
export const POLVO_DONE_SAID = "(no words from the owner: work you handed off just came back)";

type Item = Record<string, unknown>;

/** The body's `input` as a list of items (a bare string is one user message). */
export function inputOf(body: unknown): Item[] {
  const input = isRecord(body) ? body.input : undefined;
  if (typeof input === "string") return [{ role: "user", content: input }];
  return Array.isArray(input) ? input.filter(isRecord) : [];
}

/** The text of a message's content: a string, or the parts' `text`. */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p) =>
      typeof p === "string" ? p : isRecord(p) && typeof p.text === "string" ? p.text : "",
    )
    .join("");
}

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);

function roleOf(role: unknown): "system" | "assistant" | "user" {
  if (role === "developer" || role === "system") return "system";
  return role === "assistant" ? "assistant" : "user";
}

function addCall(out: FastModelMessage[], item: Item): void {
  const call: FastModelToolCall = {
    id: str(item.call_id) || str(item.id),
    name: str(item.name),
    arguments: str(item.arguments, "{}") || "{}",
  };
  const prev = out.at(-1);
  if (prev?.role === "assistant") (prev.toolCalls ??= []).push(call);
  else out.push({ role: "assistant", content: null, toolCalls: [call] });
}

function messageOf(item: Item): FastModelMessage | null {
  if (item.type === "function_call_output") {
    const output =
      typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? "");
    return { role: "tool", toolCallId: str(item.call_id), content: output };
  }
  if (typeof item.role !== "string") return null;
  const role = roleOf(item.role);
  let content = textOf(item.content);
  if (role === "user" && content.trim() === POLVO_DONE) content = POLVO_DONE_SAID;
  return content ? { role, content } : null;
}

/** Mends the pairs the model insists on: every result has its call, every call a result. */
function mend(out: FastModelMessage[]): FastModelMessage[] {
  const asked = new Set(
    out.flatMap((m) => (m.role === "assistant" ? (m.toolCalls ?? []).map((c) => c.id) : [])),
  );
  const answered = new Set(out.flatMap((m) => (m.role === "tool" ? [m.toolCallId] : [])));
  return out.flatMap((m): FastModelMessage[] => {
    if (m.role === "tool" && !asked.has(m.toolCallId))
      return [{ role: "system", content: `A tool returned: ${m.content}` }];
    if (m.role !== "assistant") return [m];
    const missing = (m.toolCalls ?? []).filter((c) => !answered.has(c.id));
    return [
      m,
      ...missing.map((c): FastModelMessage => ({
        role: "tool",
        toolCallId: c.id,
        content: "(no result)",
      })),
    ];
  });
}

/** The Responses input as chat messages. */
export function toMessages(items: Item[]): FastModelMessage[] {
  const out: FastModelMessage[] = [];
  for (const item of items) {
    if (item.type === "function_call") addCall(out, item);
    else {
      const m = messageOf(item);
      if (m) out.push(m);
    }
  }
  return mend(out);
}

/** The last user message of the input, as the model reads it. Empty: none. */
export function lastUserText(messages: FastModelMessage[]): string {
  const m = messages.findLast((x) => x.role === "user");
  return m?.role === "user" ? m.content : "";
}
