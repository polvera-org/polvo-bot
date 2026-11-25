// Line-delimited JSON, as harness CLIs print it (`--output-format stream-json`).

/**
 * One stdout line to one message. Anything that is not a JSON object (blank lines, banners,
 * truncated output, bare numbers) is undefined, so a noisy CLI never breaks a run.
 */
export function parseJsonLine(line: string): Record<string, unknown> | undefined {
  const text = line.trim();
  if (!text.startsWith("{")) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    // ignore: not JSON (a banner or a truncated line), so it is not a message
    return undefined;
  }
}

/**
 * Splits a byte stream into JSON messages when the source is not line-buffered already
 * (`spawnHarness` is; a socket or a file read is not). `push` returns the messages completed by
 * the chunk; `end` returns what an unterminated last line held.
 */
export function createJsonLineParser(): {
  push(chunk: string | Uint8Array): Record<string, unknown>[];
  end(): Record<string, unknown>[];
} {
  const decoder = new TextDecoder();
  let rest = "";
  const take = (lines: string[]) =>
    lines.flatMap((line) => {
      const msg = parseJsonLine(line);
      return msg ? [msg] : [];
    });
  return {
    push(chunk) {
      rest += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      return take(lines);
    },
    end() {
      const last = rest + decoder.decode();
      rest = "";
      return take([last]);
    },
  };
}
