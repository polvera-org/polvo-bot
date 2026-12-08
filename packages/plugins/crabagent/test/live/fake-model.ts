// The live tests' stand-in for Anthropic's streaming Messages API, reached as polvo's model proxy:
// it asks for one `bash` call per command, each once the request before it carries the previous
// call's result, then says "Done.". No spend.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { isRecord } from "@polvo/base";

export interface FakeModel {
  url: string;
  /** Every request's body, with `_auth` (its x-api-key) and `_path`. */
  bodies: Record<string, unknown>[];
  close(): Promise<void>;
}

const event = (v: Record<string, unknown>) => `event: ${String(v.type)}\ndata: ${JSON.stringify(v)}\n\n`;

/** One streamed Messages answer: a text or one `tool_use` block, then the stop. */
function sse(block: { text: string } | { tool: string; id: string; input: Record<string, unknown> }, stop: string): string {
  const start =
    "text" in block ? { type: "text", text: "" } : { type: "tool_use", id: block.id, name: block.tool, input: {} };
  const delta =
    "text" in block ? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(block.input) };
  return [
    event({ type: "message_start", message: { id: "m", model: "claude-haiku-5-5", usage: { input_tokens: 10, output_tokens: 1 } } }),
    event({ type: "content_block_start", index: 0, content_block: start }),
    event({ type: "content_block_delta", index: 0, delta }),
    event({ type: "content_block_stop", index: 0 }),
    event({ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 7 } }),
    event({ type: "message_stop" }),
  ].join("");
}

/**
 * The stand-in model on 127.0.0.1: one `bash` call per command, each once the request before it
 * carries the previous call's result, then "Done.".
 */
export async function fakeModel(commands: string | string[]): Promise<FakeModel> {
  const steps = typeof commands === "string" ? [commands] : commands;
  const bodies: Record<string, unknown>[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
      bodies.push({ ...body, _auth: req.headers["x-api-key"], _path: req.url });
      const answered = JSON.stringify(body.messages ?? []).split('"tool_result"').length - 1;
      const command = steps[answered];
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(command === undefined
          ? sse({ text: "Done." }, "end_turn")
          : sse({ tool: "bash", id: `toolu_${answered + 1}`, input: { command } }, "tool_use"));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    bodies,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

/** The text of a `tool_result` block: a string, or its text parts joined. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: unknown) => (isRecord(c) && typeof c.text === "string" ? c.text : "")).join("");
}

/** The text of each `tool_result` block of a Messages request, in order. */
export function toolResultTexts(body: Record<string, unknown>): string[] {
  const messages: unknown[] = Array.isArray(body.messages) ? body.messages : [];
  const blocks = messages.flatMap((m): unknown[] => (isRecord(m) && Array.isArray(m.content) ? m.content : []));
  return blocks
    .filter((b): b is Record<string, unknown> => isRecord(b) && b.type === "tool_result")
    .map((b) => resultText(b.content));
}

/** The text of every `tool_result` block of a Messages request, joined. */
export function toolResults(body: Record<string, unknown>): string {
  return toolResultTexts(body).join("\n");
}

/** `NAME=value` lines of the command's stdout: the result as text, or crabagent's JSON with `stdout`. */
export function printed(result: string, names: string[]): Record<string, string> {
  let out = result;
  try {
    const parsed = JSON.parse(result) as unknown;
    if (isRecord(parsed) && typeof parsed.stdout === "string") out = parsed.stdout;
  } catch {
    // ignore: the result is plain text
  }
  const lines = out.split("\n").filter((l) => names.some((v) => l.startsWith(`${v}=`)));
  return Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}
