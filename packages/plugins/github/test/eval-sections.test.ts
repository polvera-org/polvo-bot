import { expect, test } from "vitest";

import { prEvalSections, type PrSectionsInput } from "../src/eval-sections.js";

const input = (over: Partial<PrSectionsInput> = {}): PrSectionsInput => ({
  repo: "acme/app",
  number: 12,
  changedFiles: 2,
  additions: 5,
  deletions: 1,
  title: "Fix it",
  body: "Body",
  diff: "diff --git a/x b/x\n",
  ...over,
});

test("sections come in rubric order with the trusted flags", () => {
  const { sections } = prEvalSections(input());
  expect(sections.map(({ label, trusted }) => [label, trusted])).toEqual([
    ["pr_summary", true],
    ["linked_issues", false],
    ["pr_description", false],
    ["merged_diff", false],
  ]);
  expect(JSON.parse(sections[0]!.text)).toEqual({
    repo: "acme/app",
    pr_number: 12,
    changed_files: 2,
    additions: 5,
    deletions: 1,
  });
  expect(sections[1]!.text).toBe("[]");
  expect(sections[3]!.text).toBe("diff --git a/x b/x\n");
  expect(sections[3]!.diffStats).toBeUndefined();
});

test("the diff carries its stats", () => {
  const diffStats = [{ path: "x", additions: 1, deletions: 0 }];
  expect(prEvalSections(input({ diffStats })).sections[3]!.diffStats).toEqual(diffStats);
});

test("title and body are clipped with a plain slice", () => {
  const { sections } = prEvalSections(
    input({
      title: "t".repeat(400),
      body: "b".repeat(5000),
      issues: [{ title: "i".repeat(400), body: "j".repeat(9000), insider: true }],
    }),
  );
  const description = JSON.parse(sections[2]!.text) as { title: string; body: string };
  expect(description.title).toBe("t".repeat(300));
  expect(description.body).toBe("b".repeat(4000));
  const [issue] = JSON.parse(sections[1]!.text) as { title: string; body: string }[];
  expect(issue).toEqual({ title: "i".repeat(300), body: "j".repeat(8000) });
});

test("only the first two insider issues are kept", () => {
  const issue = (title: string, insider: boolean) => ({ title, body: "", insider });
  const { sections } = prEvalSections(
    input({ issues: [issue("out", false), issue("a", true), issue("b", true), issue("c", true)] }),
  );
  expect((JSON.parse(sections[1]!.text) as { title: string }[]).map((i) => i.title)).toEqual(["a", "b"]);
});

test("redact lists the identities as trimmed strings and drops empty ones", () => {
  const { redact } = prEvalSections(
    input({ identities: ["octo", 42, " Octo Cat ", "", "  ", null, undefined, "a@b.c"] }),
  );
  expect(redact).toEqual(["octo", "42", "Octo Cat", "a@b.c"]);
});
