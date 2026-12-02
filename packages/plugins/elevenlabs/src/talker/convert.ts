// ElevenLabs' request to the voice route, read (voice calls plan §6, ported from the spike's
// `apps/brain/src/talker.mjs`). ElevenLabs sends the OpenAI Responses shape: `model`, `stream`,
// `input`, `max_output_tokens`, `temperature` and `tools`, and nothing that names the call (the call
// is the `X-Conversation-Id` header). Only `input` matters to the talker: the model, its settings and
// its tools are fixed by Polvo, so the body's are not read.
//
// `input` becomes chat messages for the fast model. Anything not recognised is skipped. The model
// refuses a tool result without its call, or a call without a result, so both are mended. Turns of
// silence are left out: ElevenLabs' `...` (the owner said nothing for a while) and the talker's
// `skip_turn` calls that answered them (`silence.ts`). The model was never asked about them.
//
// ElevenLabs sends the whole conversation on every turn, so a long call (or a hostile body, up to
// the route's 1 MiB) would grow every turn's cost and first-word time without bound. Only the
// newest {@link MAX_INPUT_CHARS} characters go to the model, the oldest dropped first, a tool call
// never parted from its result (review-core SF-3).
import { isRecord } from "@polvo/base";
import type { FastModelMessage, FastModelToolCall } from "@polvo/kernel";

import { SKIP_TURN } from "./tools.js";

/** What the page sends as a user message when handed-off work came back and the agent is quiet. */
export const POLVO_DONE = "[[polvo-done]]";
/** What the model reads in its place: nobody spoke. */
export const POLVO_DONE_SAID = "(no words from the owner: news about work you handed off just came in)";

/**
 * What ElevenLabs sends as the owner's words when they said nothing for `turn_timeout` seconds:
 * `...`, or the one-character ellipsis. Only the whole message, trimmed, is silence.
 */
export const SILENCE_TEXTS: readonly string[] = ["...", "\u2026"];

/** Whether a user message's text is ElevenLabs' turn of silence, not the owner speaking. */
export const isSilenceText = (text: string): boolean => SILENCE_TEXTS.includes(text.trim());

/** The most characters of the conversation sent to the model in one turn (the prompt aside). */
export const MAX_INPUT_CHARS = 48_000;
/** Put first when older talk was left out. */
export const CUT_NOTE =
  "Earlier talk on this call was left out to keep replies quick. Do not guess what was said in it.";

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
  if (role === "user" && isSilenceText(content)) return null;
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
  const skipped = new Set(
    items.flatMap((i) => (i.type === "function_call" && i.name === SKIP_TURN ? [str(i.call_id) || str(i.id)] : [])),
  );
  const out: FastModelMessage[] = [];
  for (const item of items) {
    if (item.type === "function_call" && item.name === SKIP_TURN) continue;
    if (item.type === "function_call_output" && skipped.has(str(item.call_id))) continue;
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

/** A message's size in characters: its text and the arguments of its tool calls. */
function sizeOf(m: FastModelMessage): number {
  const text = m.content?.length ?? 0;
  if (m.role !== "assistant" || !m.toolCalls) return text;
  return text + m.toolCalls.reduce((n, c) => n + c.name.length + c.arguments.length, 0);
}

/** Keeps the end of each text in `n` characters; tool arguments longer than that become `{}`. */
function clip(m: FastModelMessage, n: number): FastModelMessage {
  if (m.role !== "assistant") return { ...m, content: m.content.slice(-n) };
  return {
    ...m,
    content: m.content === null ? null : m.content.slice(-n),
    ...(m.toolCalls
      ? { toolCalls: m.toolCalls.map((c) => (c.arguments.length > n ? { ...c, arguments: "{}" } : c)) }
      : {}),
  };
}

/**
 * The newest messages that fit in `max` characters, oldest dropped first, with {@link CUT_NOTE}
 * first when any were. A tool call and its results are kept or dropped together. When even the
 * newest one (or call with its results) is over, the end of its text is kept.
 */
export function capMessages(messages: FastModelMessage[], max = MAX_INPUT_CHARS): FastModelMessage[] {
  // Units: a message alone, or a call with every result that answers it (and anything between).
  const units: FastModelMessage[][] = [];
  const unitOfCall = new Map<string, number>();
  for (const m of messages) {
    const at = m.role === "tool" ? unitOfCall.get(m.toolCallId) : undefined;
    if (at !== undefined) {
      const merged = units.splice(at).flat();
      units.push([...merged, m]);
      for (const [id, u] of unitOfCall) if (u > at) unitOfCall.set(id, at);
      continue;
    }
    units.push([m]);
    if (m.role === "assistant") for (const c of m.toolCalls ?? []) unitOfCall.set(c.id, units.length - 1);
  }
  const size = (u: FastModelMessage[]) => u.reduce((n, m) => n + sizeOf(m), 0);
  let room = max;
  let first = units.length;
  while (first > 0 && size(units[first - 1]!) <= room) {
    room -= size(units[first - 1]!);
    first--;
  }
  if (first === 0) return messages;
  const newest = units.at(-1)!;
  const kept =
    first === units.length
      ? newest.map((m) => clip(m, Math.floor(max / newest.length)))
      : units.slice(first).flat();
  return [{ role: "system", content: CUT_NOTE }, ...kept];
}
