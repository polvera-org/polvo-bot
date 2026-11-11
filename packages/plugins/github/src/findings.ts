// The Reviewer's answer, parsed (contract §5): exactly one fenced `polvo-findings` JSON block,
// strict schema, hard length caps. Anything else is `invalid_output` and nothing is posted.
import { githubFindingsSchema, type GithubFindings } from "@polvo/shared";

const BLOCK_RE = /```polvo-findings[^\S\n]*\n([\s\S]*?)\n[^\S\n]*```/g;

export type ParsedFindings = { ok: true; findings: GithubFindings } | { ok: false; error: string };

export function parseFindings(text: string): ParsedFindings {
  const blocks = [...text.matchAll(BLOCK_RE)].map((m) => m[1] ?? "");
  if (blocks.length === 0)
    return { ok: false, error: "The Reviewer's answer has no polvo-findings block." };
  if (blocks.length > 1)
    return { ok: false, error: `The Reviewer's answer has ${blocks.length} polvo-findings blocks; it must have one.` };
  let json: unknown;
  try {
    json = JSON.parse(blocks[0]!);
  } catch {
    return { ok: false, error: "The Reviewer's polvo-findings block is not valid JSON." };
  }
  const parsed = githubFindingsSchema.safeParse(json);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      error: `The Reviewer's findings do not match the format: ${first ? `${first.path.join(".") || "block"}: ${first.message}` : "invalid"}.`,
    };
  }
  return { ok: true, findings: parsed.data };
}

export const countFindings = (f: GithubFindings) => ({
  minor: f.findings.filter((x) => x.severity === "minor").length,
  needsHuman: f.findings.filter((x) => x.severity === "needs_human").length,
});
