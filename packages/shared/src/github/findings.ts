import { z } from "zod";

// --- findings ------------------------------------------------------------------------------------

/** Version 1 (the standard rubric) has no `major`. */
export const GITHUB_FINDING_SEVERITIES_V1 = ["minor", "needs_human"] as const;
/** Version 2 (the autonomous rubric): `major` is a real problem the fixer decides on its own. */
export const GITHUB_FINDING_SEVERITIES = ["minor", "major", "needs_human"] as const;
export const githubFindingSeverity = z.enum(GITHUB_FINDING_SEVERITIES);
export type GithubFindingSeverity = z.infer<typeof githubFindingSeverity>;

/**
 * `permissions` (#258): who is allowed to do something. The plugin holds such a finding as a
 * question for the owner, whatever severity the reviewer wrote. Additive: stored rows still parse.
 */
export const GITHUB_FINDING_CATEGORIES = [
  "style",
  "lint",
  "typo",
  "bug",
  "design",
  "security",
  "permissions",
  "behaviour",
  "tests",
  "other",
] as const;

/**
 * One finding as the Reviewer agent must output it (inside a fenced `polvo-findings` JSON block,
 * see the contract). Lengths are hard caps: the plugin trims over-long text before it parses a
 * finding, and stored findings must fit. Version 1.
 */
export const githubFindingV1Schema = z.strictObject({
  severity: z.enum(GITHUB_FINDING_SEVERITIES_V1),
  category: z.enum(GITHUB_FINDING_CATEGORIES),
  /** Repo-relative, forward slashes, no `..`. Null: about the PR as a whole. */
  path: z
    .string()
    .min(1)
    .max(400)
    .regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\n\r]+$/)
    .nullable(),
  /** Line in the PR's head version of `path` (the RIGHT side). Null: file-level. */
  line: z.number().int().positive().nullable(),
  /** One line. */
  title: z.string().min(1).max(120),
  /** Markdown; sanitized by the host's allowlist (`agentMarkdown`) before posting. */
  body: z.string().min(1).max(2000),
  /**
   * For `minor`: what to change, in words. Markdown, sanitized like `body` before posting. Code goes
   * in the fix run, never in a suggestion block.
   */
  fix: z.string().max(1000).nullable(),
});
export type GithubFindingV1 = z.infer<typeof githubFindingV1Schema>;

/**
 * A finding of version 2 (design §2.5). A `needs_human` finding is a question: it must carry
 * `question` (one sentence ending in a question mark), 2 to 4 `options` and the `recommended`
 * one of them. A `major` finding must carry `decision`: "Chose X over Y because Z". The new
 * fields may be left out where they do not apply; they read as null.
 */
export const githubFindingV2Schema = githubFindingV1Schema
  .extend({
    severity: githubFindingSeverity,
    question: z
      .string()
      .min(2)
      .max(300)
      .regex(/^[^\n\r]*\?$/, "One sentence ending in a question mark.")
      .nullable()
      .default(null),
    options: z.array(z.string().min(1).max(200)).min(2).max(4).nullable().default(null),
    recommended: z.string().min(1).max(200).nullable().default(null),
    decision: z.string().min(1).max(500).nullable().default(null),
  })
  .superRefine((f, ctx) => {
    if (f.severity === "needs_human") {
      for (const key of ["question", "options", "recommended"] as const)
        if (f[key] === null) ctx.addIssue({ code: "custom", path: [key], message: "A question needs this." });
      if (f.options && f.recommended !== null && !f.options.includes(f.recommended))
        ctx.addIssue({ code: "custom", path: ["recommended"], message: "Must be one of the options." });
    }
    if (f.severity === "major" && f.decision === null)
      ctx.addIssue({ code: "custom", path: ["decision"], message: "A major finding needs its decision." });
  });
export type GithubFindingV2 = z.infer<typeof githubFindingV2Schema>;

export type GithubFinding = GithubFindingV1 | GithubFindingV2;

/** A short overall verdict, markdown; sanitized by the host's allowlist (`agentMarkdown`) before posting. */
const findingsSummary = z.string().max(1500);

export const githubFindingsV1Schema = z.strictObject({
  version: z.literal(1),
  summary: findingsSummary,
  findings: z.array(githubFindingV1Schema).max(50),
});
export const githubFindingsV2Schema = z.strictObject({
  version: z.literal(2),
  summary: findingsSummary,
  findings: z.array(githubFindingV2Schema).max(50),
});

/** Both versions parse: rows stored as version 1 stay readable (design §2.8). */
export const githubFindingsSchema = z.discriminatedUnion("version", [
  githubFindingsV1Schema,
  githubFindingsV2Schema,
]);
export type GithubFindings = z.infer<typeof githubFindingsSchema>;
