// The engine's redactor (architecture 7.5), provided as the kernel's `Redact` service. One per
// process. It masks every known literal secret, from named sources that are replaced as a whole
// (`credentials:<spaceId>`, `dotenv:<dir>`, `host-env`), and every token shape in ./patterns.ts.
//
// The kernel's `Redactor.redact(text)` has no space argument, so one space's secrets are masked in
// every space's text. Masking more is safe; what it reveals is only that "[redacted]" appeared.
import type { Redactor } from "@polvo/kernel";

import { isSensitiveKey, isSensitivePath, REDACTED, SHAPES } from "./patterns.js";
import { dotenvValues, envSecrets } from "./sources.js";

/** Literals shorter than this are ignored: masking "admin" everywhere breaks every transcript. */
export const MIN_SECRET_LENGTH = 8;

/** A half-open range [start, end) of text to mask. */
export type Range = readonly [number, number];

/** One match: `[from, to)` is masked; `start` is where the whole match (with its label) begins. */
export interface Span {
  start: number;
  from: number;
  to: number;
}

export interface SecretRedactor extends Redactor {
  /** Replaces the values of one named source. Values shorter than the minimum are dropped. */
  setSource(key: string, values: Iterable<string>, opts?: { minLength?: number }): void;
  clearSource(key: string): void;
  /** Re-reads `.env*` values under each directory (a checkout at run start and end). */
  refreshDotenv(...dirs: string[]): Promise<void>;
  /** Drops the `.env*` values of directories that are gone. */
  forgetDotenv(...dirs: string[]): void;
  /** A safe one-line description of an error: its message, redacted. Never the stack. */
  redactError(err: unknown): string;
  /** Ranges of `text` to mask, sorted and merged. */
  ranges(text: string): Range[];
  /** Every match, unmerged, with where its label starts. The streaming redactor builds on this. */
  spans(text: string): Span[];
  /** Length of the longest known literal. */
  maxLiteralLength(): number;
  /** How many distinct literals are known. */
  count(): number;
}

export interface SecretRedactorOptions {
  /** The host process env. Its secret-looking values become the `host-env` source. */
  hostEnv?: Readonly<Record<string, string | undefined>>;
  /** Extra fixed literals (source `fixed`). */
  secrets?: string[];
}

const DOTENV_MIN = 6;

export function createSecretRedactor(opts: SecretRedactorOptions = {}): SecretRedactor {
  const sources = new Map<string, string[]>();
  let literals: string[] = [];

  const rebuild = () => {
    const all = new Set<string>();
    for (const values of sources.values()) for (const v of values) all.add(v);
    literals = [...all].sort((a, b) => b.length - a.length);
  };

  const setSource = (key: string, values: Iterable<string>, o: { minLength?: number } = {}) => {
    const min = o.minLength ?? MIN_SECRET_LENGTH;
    const kept = new Set<string>();
    for (const v of values) {
      if (typeof v !== "string" || v.length < min) continue;
      kept.add(v);
      // The same secret as it appears in a URL or a query string.
      const encoded = encodeURIComponent(v);
      if (encoded !== v) kept.add(encoded);
      // And inside a JSON string, where quotes and backslashes are escaped.
      const json = JSON.stringify(v).slice(1, -1);
      if (json !== v) kept.add(json);
    }
    if (kept.size === 0) sources.delete(key);
    else sources.set(key, [...kept]);
    rebuild();
  };

  const spans = (text: string): Span[] => {
    const out: Span[] = [];
    for (const lit of literals) {
      let at = text.indexOf(lit);
      while (at !== -1) {
        out.push({ start: at, from: at, to: at + lit.length });
        at = text.indexOf(lit, at + 1);
      }
    }
    for (const shape of SHAPES) {
      shape.lastIndex = 0;
      for (const m of text.matchAll(shape)) {
        const span = m.indices?.groups?.s ?? m.indices?.[0];
        if (span && span[1] > span[0]) out.push({ start: m.index, from: span[0], to: span[1] });
      }
    }
    return out;
  };

  const ranges = (text: string): Range[] => {
    const found = spans(text).map((x): [number, number] => [x.from, x.to]);
    if (found.length === 0) return [];
    found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const merged: [number, number][] = [];
    for (const r of found) {
      const last = merged.at(-1);
      if (last && r[0] < last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([r[0], r[1]]);
    }
    return merged;
  };

  const redact = (input: string): string => {
    const text = typeof input === "string" ? input : String(input);
    const rs = ranges(text);
    if (rs.length === 0) return text;
    let out = "";
    let pos = 0;
    for (const [s, e] of rs) {
      out += text.slice(pos, s) + REDACTED;
      pos = e;
    }
    return out + text.slice(pos);
  };

  const walk = (value: unknown, seen: WeakSet<object>): unknown => {
    if (typeof value === "string") return redact(value);
    if (value === null || typeof value !== "object") return value;
    if (seen.has(value)) return "[circular]";
    // The current path only: a value seen twice but not inside itself is not a cycle.
    seen.add(value);
    try {
      if (value instanceof Error) {
        // Whole enough to debug from (code, stack, details, cause), and every part redacted.
        const out: Record<string, unknown> = { name: value.name, message: redact(value.message) };
        const code = (value as { code?: unknown }).code;
        if (typeof code === "string" || typeof code === "number") out.code = code;
        if (value.stack) out.stack = redact(value.stack);
        const details = (value as { details?: unknown }).details;
        if (details !== undefined) out.details = walk(details, seen);
        if (value.cause !== undefined) out.cause = walk(value.cause, seen);
        return out;
      }
      if (Array.isArray(value)) return value.map((v) => walk(v, seen));
      const toJSON = (value as { toJSON?: unknown }).toJSON;
      if (typeof toJSON === "function") {
        // Dates, buffers and the like: their JSON form, redacted.
        return walk((toJSON as () => unknown).call(value), seen);
      }
      // Plain objects and class instances alike: own enumerable fields.
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[redact(k)] =
          isSensitiveKey(k) && typeof v === "string" && v !== "" ? REDACTED : walk(v, seen);
      }
      return out;
    } finally {
      seen.delete(value);
    }
  };

  if (opts.hostEnv) setSource("host-env", envSecrets(opts.hostEnv));
  if (opts.secrets) setSource("fixed", opts.secrets);

  return {
    redact,
    redactJson: <T>(value: T): T => walk(value, new WeakSet()) as T,
    isSensitivePath,
    setSource,
    clearSource(key) {
      sources.delete(key);
      rebuild();
    },
    async refreshDotenv(...dirs) {
      for (const dir of dirs)
        setSource(`dotenv:${dir}`, await dotenvValues(dir), { minLength: DOTENV_MIN });
    },
    forgetDotenv(...dirs) {
      for (const dir of dirs) sources.delete(`dotenv:${dir}`);
      rebuild();
    },
    redactError(err) {
      if (err instanceof Error) return redact(`${err.name}: ${err.message}`);
      return redact(typeof err === "string" ? err : safeString(err));
    },
    ranges,
    spans,
    maxLiteralLength: () => literals[0]?.length ?? 0,
    count: () => literals.length,
  };
}

function safeString(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    // ignore: a cycle or a BigInt has no JSON form; the placeholder says so
    return "[unprintable]";
  }
}
