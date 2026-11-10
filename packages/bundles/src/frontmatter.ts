// A tiny reader for the front matter of the content files. Only what the files use:
// `key: value` lines, where value is a number, true/false, an inline list `[a, b]` or text.

export type Meta = Record<string, string | number | boolean | string[]>;

function scalar(raw: string): string | number | boolean {
  if (/^-?\d+$/.test(raw)) return Number(raw);
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return JSON.parse(raw) as string;
  return raw;
}

export function parseFrontmatter(text: string, source: string): { meta: Meta; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replaceAll("\r\n", "\n"));
  if (!m) throw new Error(`${source}: missing front matter`);
  const meta: Meta = {};
  for (const line of m[1]!.split("\n")) {
    if (!line.trim()) continue;
    const kv = /^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`${source}: cannot read front matter line "${line}"`);
    const [, key, raw] = kv as unknown as [string, string, string];
    if (key in meta) throw new Error(`${source}: "${key}" appears twice`);
    const value = raw.trim();
    if (value.startsWith("[") && value.endsWith("]")) {
      const inner = value.slice(1, -1).trim();
      meta[key] = inner ? inner.split(",").map((s) => s.trim()) : [];
    } else meta[key] = scalar(value);
  }
  return { meta, body: m[2]!.trim() + "\n" };
}

export function str(meta: Meta, key: string, source: string): string {
  const v = meta[key];
  if (typeof v !== "string" || !v) throw new Error(`${source}: "${key}" must be text`);
  return v;
}
export function num(meta: Meta, key: string, source: string): number {
  const v = meta[key];
  if (typeof v !== "number") throw new Error(`${source}: "${key}" must be a number`);
  return v;
}
export function list(meta: Meta, key: string, source: string): string[] {
  const v = meta[key];
  if (!Array.isArray(v)) throw new Error(`${source}: "${key}" must be a list like [a, b]`);
  return v;
}
export function bool(meta: Meta, key: string, source: string): boolean {
  const v = meta[key];
  if (typeof v !== "boolean") throw new Error(`${source}: "${key}" must be true or false`);
  return v;
}
