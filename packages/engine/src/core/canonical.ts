// One shape for a run event wherever it is seen. Postgres `jsonb` does not keep key order and
// refuses NUL and unpaired surrogates, so an event that went through the database would not
// serialise like the object that was streamed live. Both paths therefore pass through here:
// envelope first (`runId`, `seq`, `at`, `type`), every other key sorted at every level, strings
// made storable. `JSON.stringify` of a live event then equals that of its replay (NFR-5).
import type { RunEvent, RunEventBody } from "@polvo/kernel";

// eslint-disable-next-line no-control-regex
const NUL = /\u0000/g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** A string jsonb can hold: no NUL, no unpaired surrogate. */
export function storableString(s: string): string {
  return s.replace(NUL, "").replace(LONE_SURROGATE, "�");
}

/** A JSON value with keys sorted at every level and strings made storable. Drops what JSON drops. */
export function canonicalJson(value: unknown): unknown {
  if (typeof value === "string") return storableString(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean" || value === null) return value;
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map((v) => canonicalJson(v) ?? null);
  if (typeof value === "object") {
    const withToJson = value as { toJSON?: () => unknown };
    if (typeof withToJson.toJSON === "function") return canonicalJson(withToJson.toJSON());
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = canonicalJson((value as Record<string, unknown>)[key]);
      if (v !== undefined) out[storableString(key)] = v;
    }
    return out;
  }
  return undefined;
}

/** What is stored in `run_events.data`: the body without `type`, plus `at`. */
export function eventData(at: string, body: RunEventBody): Record<string, unknown> {
  const { type: _type, ...rest } = body as RunEventBody & Record<string, unknown>;
  return canonicalJson({ ...rest, at }) as Record<string, unknown>;
}

/** The event as streamed and as replayed, from its stored parts. */
export function eventFromParts(
  runId: string,
  seq: number,
  type: string,
  data: Record<string, unknown>,
): RunEvent {
  const { at, ...rest } = canonicalJson(data) as Record<string, unknown>;
  return { runId, seq, at: typeof at === "string" ? at : "", type, ...rest } as unknown as RunEvent;
}
