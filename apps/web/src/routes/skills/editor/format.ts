/** Small markdown helpers for the toolbar: pure, so they can be tested without a browser. */

export type Format = "heading" | "bold" | "list" | "code" | "link";

export interface Edit {
  value: string;
  start: number;
  end: number;
}

const lineStart = (v: string, i: number) => v.lastIndexOf("\n", i - 1) + 1;
const lineEnd = (v: string, i: number) => {
  const n = v.indexOf("\n", i);
  return n === -1 ? v.length : n;
};

/** Apply one formatting to the selection (or the word/line under the cursor). */
export function applyFormat(value: string, start: number, end: number, kind: Format): Edit {
  if (kind === "heading" || kind === "list") {
    const a = lineStart(value, start);
    const b = lineEnd(
      value,
      Math.max(start, end > start && value[end - 1] === "\n" ? end - 1 : end),
    );
    const lines = value.slice(a, b).split("\n");
    let next: string[];
    if (kind === "heading") {
      // Cycle: none → ## → ### → none.
      const m = lines[0]!.match(/^(#{1,6})\s/);
      const level = m ? m[1]!.length : 0;
      const to = level === 0 ? 2 : level === 2 ? 3 : 0;
      const strip = (l: string) => l.replace(/^#{1,6}\s+/, "");
      next = lines.map((l, i) => (i === 0 ? (to ? `${"#".repeat(to)} ${strip(l)}` : strip(l)) : l));
    } else {
      const all = lines.filter((l) => l.trim()).every((l) => /^[-*]\s/.test(l));
      next = lines.map((l) =>
        all ? l.replace(/^[-*]\s/, "") : l.trim() ? `- ${l.replace(/^[-*]\s/, "")}` : l,
      );
    }
    const text = next.join("\n");
    return { value: value.slice(0, a) + text + value.slice(b), start: a, end: a + text.length };
  }

  let s = start;
  let e = end;
  if (s === e) {
    // No selection: take the word under the cursor.
    while (s > 0 && /[^\s]/.test(value[s - 1]!)) s--;
    while (e < value.length && /[^\s]/.test(value[e]!)) e++;
  }
  const picked = value.slice(s, e);

  if (kind === "bold" || kind === "code") {
    const multi = kind === "code" && picked.includes("\n");
    const open = multi ? "```\n" : kind === "bold" ? "**" : "`";
    const close = multi ? "\n```" : open;
    if (
      picked.startsWith(open) &&
      picked.endsWith(close) &&
      picked.length >= open.length + close.length
    ) {
      const inner = picked.slice(open.length, picked.length - close.length);
      return { value: value.slice(0, s) + inner + value.slice(e), start: s, end: s + inner.length };
    }
    const text = open + picked + close;
    const at = s + open.length;
    return {
      value: value.slice(0, s) + text + value.slice(e),
      start: at,
      end: at + picked.length,
    };
  }

  // link: [text](https://) with the address selected, ready to paste over.
  const label = picked || "link text";
  const url = "https://";
  const text = `[${label}](${url})`;
  const from = s + label.length + 3;
  return { value: value.slice(0, s) + text + value.slice(e), start: from, end: from + url.length };
}
