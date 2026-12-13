import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { sha256Hex } from "../../packages/base/dist/node.js";
import { canonicalRubricJson, PR_QUALITY_RUBRIC } from "../../packages/shared/dist/index.js";
import { qualityRunner } from "../pr-quality-judge.mjs";

test("the PR rubric keeps the hash the signed-off calibration labels pin", () => {
  assert.equal(
    sha256Hex(canonicalRubricJson(PR_QUALITY_RUBRIC.anchors)),
    "2038627047869afd21a878adc7ce0c7985454a21fd2bd18dea70cee787698c7c",
  );
});

test("the runner judges a loaded PR through the rubric's sections", async (t) => {
  const bodies = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString()));
      const content = JSON.stringify({ evidence: ["a.ts:1"], level: 3, reason: "Fine." });
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { cost: 0.001, prompt_tokens: 1, completion_tokens: 1 },
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const saved = { ...process.env };
  t.after(() => {
    process.env = saved;
  });
  process.env.OPENROUTER_API_KEY = "test-key";
  process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${server.address().port}/api/v1`;
  const run = await qualityRunner();
  const result = await run({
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
    issues: [],
  });
  assert.equal(result.state, "scored");
  assert.deepEqual(Object.keys(result.scores.dimensions), [
    "correctness_scope",
    "simplicity",
    "tests",
  ]);
  assert.equal(
    result.rubricSha256,
    "2038627047869afd21a878adc7ce0c7985454a21fd2bd18dea70cee787698c7c",
  );
  assert.equal(bodies.length, 3);
  assert.equal(
    bodies[0].session_id,
    `quality:pr-quality:${result.rubricVersion}:github:acme/app#7@${"m".repeat(40)}`,
  );
  const system = bodies[0].messages[0].content;
  for (const label of ["pr_summary", "linked_issues", "pr_description", "merged_diff"]) {
    assert.ok(system.includes(`<${label}>`), label);
  }
  assert.ok(!system.includes("author-login"));
});
