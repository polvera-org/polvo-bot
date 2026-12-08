import { z } from "zod";

/**
 * Updating the install from the app (docs/plans/prerelease-channel.design.md, sections 3, 5 and
 * 6): official releases, and pre-release builds of a version branch for testing. The API asks the
 * host's `polvo-update` helper for an upgrade with a request file and reads its `status.json`; the
 * helper re-resolves everything itself, so nothing here is trusted below that line.
 */

/** A version branch: `v0.5.0`. The same pattern as `polvo`, `install.sh` and the workflows. */
export const VERSION_BRANCH_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

/** A pre-release build of a version branch: `0.5.0-pre.<commits>.g<sha12>`. */
export const PRE_VERSION_RE =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-pre\.([1-9][0-9]*)\.g([0-9a-f]{12})$/;

/** Any version `polvo upgrade` takes (its `VERSION_RE`). */
export const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;

/** A commit as the request names it: exactly 12 lowercase hex characters. */
export const SHA12_RE = /^[0-9a-f]{12}$/;

/** The branch, build number and commit of a pre-release version; null for any other version. */
export function prereleaseOf(version: string): { branch: string; n: number; sha: string } | null {
  const m = PRE_VERSION_RE.exec(version);
  if (!m) return null;
  return { branch: `v${m[1]}.${m[2]}.${m[3]}`, n: Number(m[4]), sha: m[5]! };
}

const DIGITS = /^[0-9]+$/;

/** `a > b` for two runs of digits of any length, without the float limit. */
function digitsGreater(a: string, b: string): boolean {
  const x = a.replace(/^0+(?=.)/, "");
  const y = b.replace(/^0+(?=.)/, "");
  return x.length !== y.length ? x.length > y.length : x > y;
}

/** Shell `${s%%<c>*}`: up to the first `c`. */
const before = (s: string, c: string): string => (s.includes(c) ? s.slice(0, s.indexOf(c)) : s);
/** Shell `${s#*<c>}`: after the first `c`, or `s` itself without one. */
const after = (s: string, c: string): string => (s.includes(c) ? s.slice(s.indexOf(c) + 1) : s);

/** `cut -d. -f<i>` of a line: a line without a dot is printed whole for every field. */
const field = (s: string, i: number): string => (s.includes(".") ? (s.split(".")[i - 1] ?? "") : s);

/**
 * `a` is a later version than `b`, exactly as `version_newer` in `deploy/workspace/polvo` orders
 * them (one table, scripts/fixtures/version-order.json, is tested against both): 1.2.10 > 1.2.9,
 * 1.2.3 > 1.2.3-rc.2 > 1.2.3-rc.1 > 1.2.3-pre.N.g…; a leading v and +build are ignored; in the
 * pre-release part numbers compare as numbers and below words, words in ASCII order, and a longer
 * list is later.
 */
export function versionNewer(left: string, right: string): boolean {
  let a = left.startsWith("v") ? left.slice(1) : left;
  let b = right.startsWith("v") ? right.slice(1) : right;
  a = before(a, "+");
  b = before(b, "+");
  if (a === b) return false;
  for (let i = 1; i <= 3; i++) {
    const x = field(before(a, "-"), i) || "0";
    const y = field(before(b, "-"), i) || "0";
    if (!DIGITS.test(x + y)) return false;
    if (digitsGreater(x, y)) return true;
    if (digitsGreater(y, x)) return false;
  }
  const pa = a.includes("-") ? after(a, "-") : "";
  const pb = b.includes("-") ? after(b, "-") : "";
  if (!pa) return pb !== "";
  if (!pb) return false;
  return prereleaseNewer(pa, pb);
}

/** The pre-release parts, dot by dot: numbers as numbers and below words, words in ASCII order, a longer list later. */
function prereleaseNewer(left: string, right: string): boolean {
  let pa = left;
  let pb = right;
  for (;;) {
    const x = before(pa, ".");
    const y = before(pb, ".");
    if (x !== y) {
      const xWord = !DIGITS.test(x);
      const yWord = !DIGITS.test(y);
      if (xWord) return yWord ? x > y : true;
      return yWord ? false : digitsGreater(x, y);
    }
    if (pa === x) return false;
    if (pb === y) return true;
    pa = after(pa, ".");
    pb = after(pb, ".");
  }
}

/** For `sort`: 1 when `a` is newer, -1 when `b` is, 0 when neither (`versionNewer` both ways). */
export function compareVersions(a: string, b: string): number {
  if (versionNewer(a, b)) return 1;
  if (versionNewer(b, a)) return -1;
  return 0;
}

// ── Wire shapes ─────────────────────────────────────────────────────────────

export const UPDATE_STATES = ["running", "succeeded", "failed", "rolled_back", "refused"] as const;
export const UPDATE_STEPS = ["resolve", "backup", "fetch", "pull", "start", "verify", "rollback", "done"] as const;

export const updateStateSchema = z.enum(UPDATE_STATES);
export type UpdateState = z.infer<typeof updateStateSchema>;
export const updateStepSchema = z.enum(UPDATE_STEPS);
export type UpdateStep = z.infer<typeof updateStepSchema>;

/**
 * The host helper's `status.json` (design 5.4), as the container reads it at
 * `/run/polvo-update/status.json`. Fields that may be null may also be left out.
 */
export const updateStatusSchema = z.object({
  schema: z.literal(1),
  /** Null when the helper refused a request it could not read (nor the API's waiting job for one). */
  id: z.string().nullable(),
  kind: z.enum(["release", "prerelease"]).nullable(),
  state: updateStateSchema,
  step: updateStepSchema,
  from: z.string(),
  to: z.string().nullable().default(null),
  branch: z.string().nullable().default(null),
  sha: z.string().nullable().default(null),
  /** A file name in the install's `backups/`, never a path. */
  backup: z.string().nullable().default(null),
  /** True: the signature was checked; false: "NOT verified" (no gh 2.49 on the host); null: unknown. */
  verified: z.boolean().nullable().default(null),
  message: z.string().nullable().default(null),
  /** The last lines `polvo upgrade` printed. */
  log: z.array(z.string()).default([]),
  exitCode: z.number().int().nullable().default(null),
  startedAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable().default(null),
});
export type UpdateStatusDto = z.infer<typeof updateStatusSchema>;

/** `GET /api/instance/update`: what runs, what is out, and the update in flight or last done. */
export const updateInfoSchema = z.object({
  running: z.object({
    version: z.string(),
    /** The commit's 12 characters, when this server knows it. */
    build: z.string().nullable(),
    channel: z.enum(["release", "prerelease"]),
    /** The version branch of a pre-release; null on a release. */
    branch: z.string().nullable(),
  }),
  /** `absent`: not a server install, or no `polvo-update` helper on it: the CLI is the way. */
  helper: z.enum(["available", "absent"]),
  /** The newest official release; null when GitHub could not be reached. */
  release: z
    .object({
      newest: z.object({ version: z.string(), publishedAt: z.string().nullable(), url: z.string() }).nullable(),
      newer: z.boolean(),
    })
    .nullable(),
  job: updateStatusSchema.nullable(),
  /** A request file the helper has not taken yet, and since when (its mtime); null when none. */
  request: z.object({ since: z.string() }).nullable(),
  checkedAt: z.string(),
});
export type UpdateInfoDto = z.infer<typeof updateInfoSchema>;

export const prereleaseBuildSchema = z.object({
  version: z.string(),
  sha: z.string(),
  /** Null when GitHub's date did not parse. */
  builtAt: z.string().nullable(),
  commitUrl: z.string(),
  /** Newer than the running version: only then can it be installed (forward only). */
  newer: z.boolean(),
});
export type PrereleaseBuildDto = z.infer<typeof prereleaseBuildSchema>;

/** `GET /api/instance/update/prereleases`: highest branch first, its newest builds first (5 at most). */
export const prereleaseListSchema = z.object({
  branches: z.array(z.object({ branch: z.string(), builds: z.array(prereleaseBuildSchema) })),
  reachable: z.boolean(),
});
export type PrereleaseListDto = z.infer<typeof prereleaseListSchema>;

/** `?refresh=1` asks GitHub again instead of answering from the last look. */
export const updateQuery = z.object({ refresh: z.string().optional() });

/** `POST /api/instance/update`. Every value fits the helper's line rule (`[A-Za-z0-9._-]{0,64}`). */
export const updateRequestInput = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("release"),
    version: z
      .string()
      .max(64)
      .regex(VERSION_RE)
      .refine((v) => !PRE_VERSION_RE.test(v), "A pre-release is installed by its branch and commit."),
  }),
  z.strictObject({
    kind: z.literal("prerelease"),
    branch: z.string().regex(VERSION_BRANCH_RE),
    sha: z.string().regex(SHA12_RE),
  }),
]);
export type UpdateRequestInput = z.infer<typeof updateRequestInput>;

export const updateStartResult = z.object({ job: updateStatusSchema });
export type UpdateStartResult = z.infer<typeof updateStartResult>;
