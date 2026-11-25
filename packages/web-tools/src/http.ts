// Small fetch helpers shared by the web tools and the research plugin's OpenRouter client.

export type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

/** Reads a body as text with a hard byte cap; aborts the stream as soon as it is crossed. */
export async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes)
    throw new Error(`response too large: ${declared} > ${maxBytes} bytes`);
  if (!res.body) return "";
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined); // ignore: the size refusal is thrown; this only stops the download
      throw new Error(`response too large: > ${maxBytes} bytes`);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export interface Citation {
  url: string;
  title?: string;
}

/**
 * The sources an OpenRouter chat completion cites, in order, without repeats: the top-level
 * `citations` (Perplexity: strings or `{ url }`) and the message's `url_citation` annotations.
 */
export function openRouterCitations(body: unknown): Citation[] {
  const b = (body ?? {}) as Record<string, unknown>;
  const choice = (b.choices as { message?: Record<string, unknown> }[] | undefined)?.[0];
  const out: Citation[] = [];
  const seen = new Map<string, Citation>();
  const add = (url: unknown, title: unknown) => {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return;
    const known = seen.get(url);
    if (known) {
      if (!known.title && typeof title === "string" && title.trim()) known.title = title.trim();
      return;
    }
    const c: Citation = { url, ...(typeof title === "string" && title.trim() ? { title: title.trim() } : {}) };
    seen.set(url, c);
    out.push(c);
  };
  for (const c of Array.isArray(b.citations) ? b.citations : [])
    if (typeof c === "string") add(c, undefined);
    else if (c && typeof c === "object") add((c as { url?: unknown }).url, (c as { title?: unknown }).title);
  for (const a of Array.isArray(choice?.message?.annotations) ? (choice.message.annotations as unknown[]) : []) {
    if (!a || typeof a !== "object") continue;
    const cite = (a as { url_citation?: { url?: unknown; title?: unknown } }).url_citation;
    add(cite?.url ?? (a as { url?: unknown }).url, cite?.title ?? (a as { title?: unknown }).title);
  }
  return out;
}

/** USD (float, as OpenRouter and Tavily report it) to integer micro-USD; 0 for anything else. */
export function usdToMicrousd(usd: unknown): number {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0) return 0;
  return Math.round(usd * 1_000_000);
}

/** Collapses whitespace and cuts at `max` characters, with an ellipsis when cut. */
export function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}
