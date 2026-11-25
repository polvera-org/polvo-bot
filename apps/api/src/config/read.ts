// The one place that turns an environment string into a value. Every reader trims, treats an
// empty value as unset, and reports a bad value into `problems` (the API refuses to start) or, for
// the lenient variables, into `warnings` (logged once at boot; the default applies).

export type Env = Readonly<Record<string, string | undefined>>;

/** A uid range, `first-last`, both from 1 up, `first <= last`. */
export type UidRange = { first: number; last: number };

export interface Reader {
  /** Trimmed; `""` is null. */
  str(name: string): string | null;
  /** The value exactly as set, untrimmed; undefined when unset. For the few that keep it. */
  raw(name: string): string | undefined;
  /** A whole number from `min` to `max`. A bad value is a problem, and `def` is returned. */
  int(name: string, def: number, min: number, max: number): number;
  /** A whole number from `min` (to `max`). A bad value is a warning, and `def` is returned. */
  intOr<D extends number | undefined>(name: string, def: D, min: number, max?: number): number | D;
  /** `1` true; unset, empty or `0` false; anything else is a problem. */
  flag(name: string): boolean;
  /** Split on `sep` (default commas and white space); empty items dropped. Unset: `[]`. */
  list(name: string, sep?: RegExp): string[];
  /** A URL with one of `protocols` (`"https:"`), trailing `/` stripped. A bad value is a problem. */
  url(name: string, protocols: string[]): string | null;
  /** `first-last` uids, spaces allowed around both numbers and the dash. A bad value is a problem. */
  uidRange(name: string): UidRange | null;
}

export function createReader(env: Env, problems: string[], warnings: string[]): Reader {
  const str = (name: string): string | null => {
    const v = env[name]?.trim();
    return v ? v : null;
  };
  return {
    str,
    raw: (name) => env[name],
    int(name, def, min, max) {
      const v = str(name);
      if (v === null) return def;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) {
        problems.push(`${name} must be a whole number from ${min} to ${max} (got "${v}").`);
        return def;
      }
      return n;
    },
    intOr(name, def, min, max = Infinity) {
      const v = str(name);
      if (v === null) return def;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) {
        const range = max === Infinity ? `of at least ${min}` : `from ${min} to ${max}`;
        const fallback = def === undefined ? "it is ignored" : `${String(def)} is used instead`;
        warnings.push(`${name} must be a whole number ${range} (got "${v}"); ${fallback}.`);
        return def;
      }
      return n;
    },
    flag(name) {
      const v = str(name);
      if (v === null || v === "0") return false;
      if (v === "1") return true;
      problems.push(`${name} must be 1 or 0 (got "${v}").`);
      return false;
    },
    list(name, sep = /[\s,]+/) {
      return (str(name) ?? "")
        .split(sep)
        .map((s) => s.trim())
        .filter(Boolean);
    },
    url(name, protocols) {
      const v = str(name);
      if (v === null) return null;
      let ok = false;
      try {
        ok = protocols.includes(new URL(v).protocol);
      } catch {
        // ignore: not a URL, reported below
        ok = false;
      }
      if (!ok) {
        const schemes = protocols.map((p) => `${p}//`).join(" or ");
        problems.push(`${name} must be a ${schemes} URL (got "${v}").`);
        return null;
      }
      return v.replace(/\/+$/, "");
    },
    uidRange(name) {
      const v = str(name);
      if (v === null) return null;
      const m = /^(\d+)\s*-\s*(\d+)$/.exec(v);
      const first = m ? Number(m[1]) : NaN;
      const last = m ? Number(m[2]) : NaN;
      if (!m || !(first >= 1) || last < first) {
        problems.push(`${name} must look like 61000-61099: first-last uids, from 1 up (got "${v}").`);
        return null;
      }
      return { first, last };
    },
  };
}
