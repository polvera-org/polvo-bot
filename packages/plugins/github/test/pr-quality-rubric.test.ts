import { sha256Hex } from "@polvo/base/node";
import { judgeQuality } from "@polvo/router";
import { canonicalRubricJson, PR_QUALITY_RUBRIC, rubricDimensionScoreSchema } from "@polvo/shared";
import { expect, test, vi } from "vitest";

import { prEvalSections } from "../src/eval-sections.js";

const ANCHORS_SHA256 = "2038627047869afd21a878adc7ce0c7985454a21fd2bd18dea70cee787698c7c";

/** A loaded PR, in the shape the calibration runner hands to the judge. */
const loaded = {
  repo: "acme/app",
  prNumber: 7,
  mergeSha: "m".repeat(40),
  changedFiles: 1,
  additions: 1,
  deletions: 0,
  title: "Change by author-login",
  body: "Body",
  diff: "diff --git a/a.ts b/a.ts\n@@ -0,0 +1 @@\n+export const a = 1;\n",
  authorLogin: "author-login",
};

test("the PR rubric keeps the hash the signed-off calibration labels pin", () => {
  expect(sha256Hex(canonicalRubricJson(PR_QUALITY_RUBRIC.anchors))).toBe(ANCHORS_SHA256);
});

test("the rubric's sections carry a loaded PR through the judge", async () => {
  // The plugin's `content()` and the calibration runner both build the subject this way.
  const { sections, redact } = prEvalSections({
    repo: loaded.repo,
    number: loaded.prNumber,
    changedFiles: loaded.changedFiles,
    additions: loaded.additions,
    deletions: loaded.deletions,
    title: loaded.title,
    body: loaded.body,
    diff: loaded.diff,
    issues: [],
    identities: [loaded.authorLogin],
  });
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() =>
    Promise.resolve(
      Response.json({
        choices: [
          { message: { content: JSON.stringify({ evidence: ["a.ts:1"], level: 3, reason: "Fine." }) } },
        ],
        usage: { cost: 0.001, prompt_tokens: 1, completion_tokens: 1 },
      }),
    ),
  );
  const result = await judgeQuality(
    {
      rubric: PR_QUALITY_RUBRIC,
      subject: {
        key: { source: "github", ref: `${loaded.repo}#${loaded.prNumber}`, version: loaded.mergeSha },
        kind: PR_QUALITY_RUBRIC.subjectKind,
        sections,
        redact,
      },
    },
    {
      apiKey: "test-key",
      fetch,
      canonicalRubricJson,
      parseScore(value) {
        const parsed = rubricDimensionScoreSchema.safeParse(value);
        return parsed.success ? parsed.data : null;
      },
    },
  );
  const bodies = fetch.mock.calls.map(([, init]) => {
    if (typeof init?.body !== "string") throw new Error("Expected a JSON request body");
    return JSON.parse(init.body) as {
      session_id: string;
      messages: [{ content: string }, { content: string }];
    };
  });
  expect(result.state).toBe("scored");
  expect(Object.keys(result.scores.dimensions)).toEqual([
    "correctness_scope",
    "simplicity",
    "tests",
  ]);
  expect(result.rubricSha256).toBe(ANCHORS_SHA256);
  expect(bodies).toHaveLength(3);
  expect(bodies[0]!.session_id).toBe(
    `quality:pr-quality:${result.rubricVersion}:github:${loaded.repo}#${loaded.prNumber}@${loaded.mergeSha}`,
  );
  const system = bodies[0]!.messages[0].content;
  for (const label of ["pr_summary", "linked_issues", "pr_description", "merged_diff"]) {
    expect(system).toContain(`<${label}>`);
  }
  expect(system).not.toContain("author-login");
});
