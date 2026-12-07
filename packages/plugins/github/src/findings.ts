// The Reviewer's answer, parsed (contract §5): exactly one fenced `polvo-findings` JSON block.
// The envelope is strict: no block, two blocks, bad JSON, a wrong `version` or `summary` is
// `invalid_output` and nothing is posted. The rubric fixes the version (github-autofix design
// §2.5): `standard` takes version 1, `autonomous` version 2. Findings are parsed one at a time
// (review M1): what is safe to repair is repaired, a finding that still fails is dropped and
// named, and the review fails only when the block had findings and every one was dropped. A
// finding about who is allowed to do something is then held as a question (#258).
import {
  githubFindingV1Schema,
  githubFindingV2Schema,
  type GithubFinding,
  type GithubFindings,
  type GithubReviewRubric,
} from "@polvo/shared";
import { z } from "zod";

const BLOCK_RE = /```polvo-findings[^\S\n]*\n([\s\S]*?)\n[^\S\n]*```/g;

/** The findings version each rubric asks for in its prompt. */
export const RUBRIC_VERSION = { standard: 1, autonomous: 2 } as const satisfies Record<GithubReviewRubric, GithubFindings["version"]>;

/** The summary's cap, the same as `githubFindingsSchema`'s. */
const SUMMARY_MAX = 1500;

/** The envelope: everything but the findings themselves, which are parsed one at a time. */
const envelopeSchema = z.strictObject({
  version: z.union([z.literal(1), z.literal(2)]),
  summary: z.string().max(SUMMARY_MAX),
  findings: z.array(z.unknown()).max(50),
});

/** A finding that did not parse after repair: where (`findings.<i>.<key>`) and why. */
export type DroppedFinding = { path: string; issue: string };

/** A `permissions` finding the host sent to the owner (`holdPermissions`): its place in the findings and the label it came with. */
export type HeldFinding = { index: number; severity: "minor" | "major" };

export type ParsedFindings =
  | { ok: true; findings: GithubFindings; dropped: DroppedFinding[]; held: HeldFinding[] }
  | { ok: false; error: string };

export function parseFindings(text: string, rubric: GithubReviewRubric = "standard"): ParsedFindings {
  const blocks = [...text.matchAll(BLOCK_RE)].map((m) => m[1] ?? "");
  if (blocks.length === 0)
    return { ok: false, error: "The Reviewer's answer has no polvo-findings block." };
  if (blocks.length > 1)
    return { ok: false, error: `The Reviewer's answer has ${blocks.length} polvo-findings blocks; it must have one.` };
  let json: unknown;
  try {
    json = JSON.parse(blocks[0]!);
  } catch {
    // ignore: the reviewer's text is untrusted; not JSON is the answer, said in the ledger
    return { ok: false, error: "The Reviewer's polvo-findings block is not valid JSON." };
  }
  const envelope = envelopeSchema.safeParse(json);
  if (!envelope.success) return { ok: false, error: `The Reviewer's findings do not match the format: ${issueText(envelope.error)}.` };
  const { version, summary, findings: raw } = envelope.data;
  const want = RUBRIC_VERSION[rubric];
  if (version !== want)
    return { ok: false, error: `The Reviewer's findings are version ${version}; this review asked for version ${want}.` };
  const schema = version === 1 ? githubFindingV1Schema : githubFindingV2Schema;
  const kept: GithubFinding[] = [];
  const dropped: DroppedFinding[] = [];
  const held: HeldFinding[] = [];
  raw.forEach((item, i) => {
    const parsed = schema.safeParse(repair(item, version));
    if (parsed.success) {
      const asked = holdPermissions(parsed.data, version);
      if (asked) held.push({ index: kept.length, severity: parsed.data.severity as HeldFinding["severity"] });
      kept.push(asked ?? parsed.data);
    } else {
      const first = parsed.error.issues[0];
      dropped.push({ path: ["findings", i, ...(first?.path ?? [])].join("."), issue: first?.message ?? "invalid" });
    }
  });
  if (raw.length > 0 && kept.length === 0) {
    const first = dropped[0]!;
    return {
      ok: false,
      error: `The Reviewer's findings do not match the format: all ${raw.length} were malformed (${first.path}: ${first.issue}).`,
    };
  }
  return {
    ok: true,
    findings: { version, summary: withDropNote(summary, dropped.length), findings: kept } as GithubFindings,
    dropped,
    held,
  };
}

/** The question the host asks for a `permissions` finding the reviewer labelled `minor` or `major`. */
export const PERMISSIONS_QUESTION = {
  question: "Is this change to who is allowed to do this intended?",
  options: ["Yes, keep it as the pull request has it", "No, apply the reviewer's fix"],
  recommended: "Yes, keep it as the pull request has it",
} as const;

/** The same question for a finding the reviewer gave no fix: its second option offers none. */
export const PERMISSIONS_QUESTION_NO_FIX = {
  question: PERMISSIONS_QUESTION.question,
  options: ["Yes, keep it as the pull request has it", "No, put it back as the base branch has it"],
  recommended: PERMISSIONS_QUESTION.recommended,
} as const;

/**
 * Who is allowed to do something is the owner's call (#258), whatever the reviewer labelled it: a
 * parsed `permissions` finding labelled `minor` (version 1) or `minor` or `major` (version 2)
 * becomes `needs_human`. In version 2 it gets the host's question (`PERMISSIONS_QUESTION`, or
 * `PERMISSIONS_QUESTION_NO_FIX` when the reviewer gave no fix); its `decision` is dropped and its
 * `fix` kept for the fixer, should the owner pick it. The fixer still never removes or loosens a
 * check (`FIX_PERMISSION_RULE`, `fix-guard.ts`): such a fix is left and reported. Null: the
 * finding stands as written.
 */
export function holdPermissions(f: GithubFinding, version: 1 | 2): GithubFinding | null {
  if (f.category !== "permissions" || f.severity === "needs_human") return null;
  if (version === 1) return { ...f, severity: "needs_human" };
  const asked = f.fix === null ? PERMISSIONS_QUESTION_NO_FIX : PERMISSIONS_QUESTION;
  return { ...f, severity: "needs_human", ...asked, options: [...asked.options], decision: null };
}

/** "N permission findings were sent to you instead of being fixed." for the ledger message. */
export const heldPermissionsText = (n: number) =>
  `${n} permission finding${n === 1 ? " was" : "s were"} sent to you instead of being fixed.`;

/** "N findings were dropped as malformed." for the posted summary and the ledger message. */
export const droppedText = (n: number) => `${n} finding${n === 1 ? " was" : "s were"} dropped as malformed.`;

function withDropNote(summary: string, n: number): string {
  if (n === 0) return summary;
  const note = droppedText(n);
  const room = SUMMARY_MAX - note.length - 1;
  const head = summary.length > room ? `${summary.slice(0, room - 1)}…` : summary;
  return head ? `${head} ${note}` : note;
}

/** Hard caps of a finding's free text; longer text is trimmed (a path never is). */
const CAPS = { title: 120, body: 2000, fix: 1000, question: 300, recommended: 200, decision: 500 } as const;
const OPTION_MAX = 200;

/**
 * The safe repairs (review M1): a missing `fix`, `decision` or `question` reads as null, over-long
 * text is trimmed, and a `recommended` that is one of the `options` after trimming and case-folding
 * becomes that option. Nothing else changes; the schema still decides.
 */
function repair(item: unknown, version: 1 | 2): unknown {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return item;
  const f: Record<string, unknown> = { ...(item as Record<string, unknown>) };
  if (!("fix" in f)) f.fix = null;
  if (version === 2) for (const key of ["decision", "question"] as const) if (!(key in f)) f[key] = null;
  for (const [key, max] of Object.entries(CAPS)) {
    const v = f[key];
    if (typeof v === "string" && v.length > max) f[key] = v.slice(0, max);
  }
  if (Array.isArray(f.options))
    f.options = f.options.map((o: unknown) => (typeof o === "string" && o.length > OPTION_MAX ? o.slice(0, OPTION_MAX) : o));
  if (Array.isArray(f.options) && typeof f.recommended === "string") {
    const fold = (s: string) => s.trim().toLowerCase();
    const want = fold(f.recommended);
    const match = f.options.find((o: unknown) => typeof o === "string" && fold(o) === want);
    if (match !== undefined) f.recommended = match;
  }
  return f;
}

function issueText(error: z.ZodError): string {
  const first = error.issues[0];
  return first ? `${first.path.join(".") || "block"}: ${first.message}` : "invalid";
}

export const countFindings = (f: GithubFindings) => ({
  minor: f.findings.filter((x) => x.severity === "minor").length,
  major: f.findings.filter((x) => x.severity === "major").length,
  needsHuman: f.findings.filter((x) => x.severity === "needs_human").length,
});

/**
 * The keys an earlier finding is known by on a re-review: its path and case-folded title, and its
 * path and line. A finding the reviewer reports again matches by either, so a reworded title on the
 * same line still counts as the earlier finding.
 */
export function findingKeys(f: Pick<GithubFinding, "path" | "line" | "title">): string[] {
  const keys = [`t:${f.path ?? ""}\n${f.title.trim().toLowerCase()}`];
  if (f.path !== null && f.line !== null) keys.push(`l:${f.path}:${f.line}`);
  return keys;
}

/**
 * A new finding that blocks the merge: a bug (the fix's own, a broken build, data loss) above
 * minor, a security problem, or a change to who is allowed to do something (#258).
 */
export const blocksMerge = (f: GithubFinding) =>
  f.category === "security" || f.category === "permissions" || (f.category === "bug" && f.severity !== "minor");

/**
 * A re-review's scope (github-autofix design §2.5): it checks what earlier reviews found and adds
 * only what blocks the merge. A finding that maps to an earlier one (`findingKeys`) is kept; a new
 * one is kept only when it `blocksMerge`; the rest are held back, not posted.
 */
export function scopeReReview(found: GithubFindings, earlier: ReadonlySet<string>): { findings: GithubFindings; heldBack: GithubFinding[] } {
  const kept: GithubFinding[] = [];
  const heldBack: GithubFinding[] = [];
  for (const f of found.findings)
    (findingKeys(f).some((k) => earlier.has(k)) || blocksMerge(f) ? kept : heldBack).push(f);
  return { findings: { ...found, findings: kept } as GithubFindings, heldBack };
}

export const heldBackText = (n: number) =>
  `${n} new finding${n === 1 ? " was" : "s were"} held back: a re-review posts only what blocks the merge.`;
