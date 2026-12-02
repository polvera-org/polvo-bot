// ElevenLabs' side of a call's Responses exchange, faked (after the spike's `scripts/try.mjs`): it
// keeps the conversation's `input`, sends it for each turn, reads the event stream back, and does
// what ElevenLabs does with a function call: the page runs it (here: `toolOutput`), and the route
// is called again with the call and its output. `nudge` sends `[[polvo-done]]` as the page does
// when handed-off work came back.
//
// `send` is how a request reaches the talker: straight to `VoiceControl.respond` in a plugin test,
// or over HTTP to the voice listener (`overHttp`) in the API's.
import { POLVO_DONE } from "../talker/convert.js";

export interface ResponsesFrame {
  /** The `event:` line. */
  event: string;
  /** The `data:` JSON. */
  data: Record<string, unknown>;
}

export interface ResponsesTurn {
  frames: ResponsesFrame[];
  /** Every `response.output_text.delta`, joined. */
  text: string;
  /** Function call items, as `response.output_item.done` closed them. */
  functionCalls: { callId: string; name: string; arguments: string }[];
  /** `data: [DONE]` came last. */
  done: boolean;
}

/** Reads a Responses event stream. */
export function parseResponses(sse: string): ResponsesTurn {
  const turn: ResponsesTurn = { frames: [], text: "", functionCalls: [], done: false };
  for (const block of sse.split("\n\n")) {
    if (!block.trim()) continue;
    const lines = block.split("\n");
    const data =
      lines
        .find((l) => l.startsWith("data:"))
        ?.slice(5)
        .trim() ?? "";
    if (data === "[DONE]") {
      turn.done = true;
      continue;
    }
    const event =
      lines
        .find((l) => l.startsWith("event:"))
        ?.slice(6)
        .trim() ?? "";
    const json = JSON.parse(data) as Record<string, unknown>;
    turn.frames.push({ event, data: json });
    if (json.type === "response.output_text.delta") turn.text += String(json.delta);
    const item = json.item as Record<string, unknown> | undefined;
    if (json.type === "response.output_item.done" && item?.type === "function_call")
      turn.functionCalls.push({
        callId: String(item.call_id),
        name: String(item.name),
        arguments: String(item.arguments),
      });
  }
  return turn;
}

/** Reads a whole reply body: a string or a stream of strings and bytes. */
export async function bodyText(body: string | AsyncIterable<string | Uint8Array>): Promise<string> {
  if (typeof body === "string") return body;
  let out = "";
  const dec = new TextDecoder();
  for await (const part of body)
    out += typeof part === "string" ? part : dec.decode(part, { stream: true });
  return out;
}

/** Sends one Responses request body; answers the stream as text. */
export type SendResponses = (body: Record<string, unknown>) => Promise<string>;

/** `send` over HTTP to a voice listener, as ElevenLabs calls it. */
export function overHttp(o: {
  url: string;
  key: string;
  conversationId: string;
  fetch?: typeof fetch;
}): SendResponses {
  const f = o.fetch ?? fetch;
  return async (body) => {
    const res = await f(new URL("/v1/responses", o.url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${o.key}`,
        "x-conversation-id": o.conversationId,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`voice route answered ${res.status}`);
    return await res.text();
  };
}

export interface FakeConversation {
  /** The conversation so far, as ElevenLabs keeps it. */
  input: Record<string, unknown>[];
  /** The owner says something: one turn, plus one more for each round of function calls. */
  say(text: string): Promise<ResponsesTurn[]>;
  /** The page's `[[polvo-done]]` nudge. */
  nudge(): Promise<ResponsesTurn[]>;
  /** Sends the input as it is, once (a retry sends it again). Adds nothing to the input. */
  send(): Promise<ResponsesTurn>;
}

export function createFakeConversation(o: {
  send: SendResponses;
  /** What the page answers for a screen tool. Default "Shown.". */
  toolOutput?: (call: { name: string; arguments: string }) => string;
  /** At most this many requests per `say`. Default 4. */
  maxRequests?: number;
  /** The request's `tools`, as ElevenLabs would send them. Default none. The talker never reads them. */
  tools?: Record<string, unknown>[];
}): FakeConversation {
  const input: Record<string, unknown>[] = [];
  const toolOutput = o.toolOutput ?? (() => "Shown.");
  const request = () => ({
    model: "polvo-voice",
    stream: true,
    input,
    max_output_tokens: 300,
    temperature: 0.5,
    tools: o.tools ?? [],
  });
  const send = async () => parseResponses(await o.send(structuredClone(request())));

  async function turns(): Promise<ResponsesTurn[]> {
    const out: ResponsesTurn[] = [];
    for (let i = 0; i < (o.maxRequests ?? 4); i++) {
      const t = await send();
      out.push(t);
      if (t.text)
        input.push({ role: "assistant", content: [{ type: "output_text", text: t.text }] });
      if (!t.functionCalls.length) break;
      for (const c of t.functionCalls)
        input.push(
          { type: "function_call", call_id: c.callId, name: c.name, arguments: c.arguments },
          { type: "function_call_output", call_id: c.callId, output: toolOutput(c) },
        );
    }
    return out;
  }

  return {
    input,
    send,
    say(text) {
      input.push({ role: "user", content: [{ type: "input_text", text }] });
      return turns();
    },
    nudge() {
      input.push({ role: "user", content: [{ type: "input_text", text: POLVO_DONE }] });
      return turns();
    },
  };
}
