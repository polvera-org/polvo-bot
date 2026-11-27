// The Responses event stream back to ElevenLabs (voice calls plan §6), as the spike's talker wrote
// it: `response.created` and `response.in_progress` at once; one assistant message, opened on the
// first word, its text as `response.output_text.delta`s, closed with the `done` events; a function
// call item for each screen tool handed back; `response.completed` with the usage; `data: [DONE]`.
// Each frame is `event: <type>` and `data: <json with type and sequence_number>`.
//
// The frames go into a queue the route reads as it comes. `stop` (ElevenLabs dropped the request)
// writes nothing more and ends the stream at once, as the spike did.
import type { FastModelToolCall } from "@polvo/kernel";

import { createQueue } from "./queue.js";

export interface ResponsesUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ResponsesWriter {
  /** What the stream sends, for the route. */
  frames: AsyncIterable<string>;
  /** Everything said so far. */
  readonly text: string;
  say(delta: string): void;
  /** Closes the message, if one is open. */
  closeMessage(): void;
  /** A function call for ElevenLabs to run (a screen tool). Closes the message first. */
  handBack(call: FastModelToolCall): void;
  /** `response.completed`, then `data: [DONE]`, and the end. */
  complete(usage: ResponsesUsage): void;
  /** Ends the stream without another frame. */
  stop(): void;
}

interface OpenMessage {
  id: string;
  index: number;
  text: string;
  done: boolean;
}

type OutputItem = Record<string, unknown>;

export function createResponsesWriter(o: {
  id: string;
  model: string;
  /** Seconds since the epoch. */
  createdAt: number;
  messageId: string;
}): ResponsesWriter {
  const q = createQueue<string>();
  let seq = 0;
  const output: OutputItem[] = [];
  let message: OpenMessage | null = null;
  let said = "";
  const send = (type: string, data: Record<string, unknown>) =>
    q.push(
      `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...data })}\n\n`,
    );
  const response = (status: string, extra: Record<string, unknown> = {}) => ({
    id: o.id,
    object: "response",
    created_at: o.createdAt,
    status,
    model: o.model,
    output: [...output],
    ...extra,
  });
  const at = (m: OpenMessage) => ({ item_id: m.id, output_index: m.index, content_index: 0 });

  send("response.created", { response: response("in_progress") });
  send("response.in_progress", { response: response("in_progress") });

  function open(): OpenMessage {
    const m: OpenMessage = { id: o.messageId, index: output.length, text: "", done: false };
    output.push({
      id: m.id,
      type: "message",
      status: "in_progress",
      role: "assistant",
      content: [],
    });
    send("response.output_item.added", { output_index: m.index, item: output[m.index] });
    send("response.content_part.added", {
      ...at(m),
      part: { type: "output_text", text: "", annotations: [] },
    });
    return m;
  }

  const writer: ResponsesWriter = {
    frames: q.read(),
    get text() {
      return said;
    },
    say(delta) {
      if (!delta || q.ended) return;
      if (message?.done) return; // one message per turn: words after a hand-back are not sent
      message ??= open();
      message.text += delta;
      said += delta;
      send("response.output_text.delta", { ...at(message), delta });
    },
    closeMessage() {
      if (!message || message.done) return;
      const part = { type: "output_text", text: message.text, annotations: [] };
      send("response.output_text.done", { ...at(message), text: message.text });
      send("response.content_part.done", { ...at(message), part });
      message.done = true;
      output[message.index] = {
        id: message.id,
        type: "message",
        status: "completed",
        role: "assistant",
        content: [part],
      };
      send("response.output_item.done", {
        output_index: message.index,
        item: output[message.index],
      });
    },
    handBack(call) {
      writer.closeMessage();
      const item = {
        id: `fc_${call.id}`,
        type: "function_call",
        status: "in_progress",
        call_id: call.id,
        name: call.name,
        arguments: "",
      };
      const index = output.push(item) - 1;
      send("response.output_item.added", { output_index: index, item });
      send("response.function_call_arguments.delta", {
        item_id: item.id,
        output_index: index,
        delta: call.arguments,
      });
      send("response.function_call_arguments.done", {
        item_id: item.id,
        output_index: index,
        arguments: call.arguments,
      });
      output[index] = { ...item, status: "completed", arguments: call.arguments };
      send("response.output_item.done", { output_index: index, item: output[index] });
    },
    complete(usage) {
      writer.closeMessage();
      const u = {
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        total_tokens: usage.inputTokens + usage.outputTokens,
      };
      send("response.completed", { response: response("completed", { usage: u }) });
      q.push("data: [DONE]\n\n");
      q.end();
    },
    stop() {
      q.end();
    },
  };
  return writer;
}
