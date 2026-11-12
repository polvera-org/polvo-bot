// The merge limits (design 2.7, 12.1): pure, in a fixed order, equal to the shared list.
import { describe, expect, it } from "vitest";
import type { MergeStat } from "@polvo/workspaces";

import { MERGE_REASONS, mergeReasons } from "../../src/index.js";

const limits = { maxLines: 1000, maxFiles: 25 };
const stat = (over: Partial<MergeStat>): MergeStat => ({
  files: 1,
  additions: 1,
  deletions: 0,
  paths: ["src/a.ts"],
  packageScriptsChanged: false,
  symlinks: [],
  ...over,
});

describe("mergeReasons", () => {
  it("has the shared list of reasons, in the same order", () => {
    // `REVIEW_REASONS` of packages/shared/src/review.ts (the engine does not import shared; the
    // API's review test compares the two lists directly).
    expect([...MERGE_REASONS]).toEqual([
      "lines",
      "files",
      "ci",
      "publish_guard",
      "package_scripts",
      "sensitive_file",
      "migration",
      "agent_config",
      "lead_choice",
      "owner",
      "pull_request",
    ]);
  });

  it("is empty for a small change of ordinary files", () => {
    expect(mergeReasons(stat({}), limits)).toEqual([]);
  });

  it("counts additions plus deletions: 1000 lines is fine, 1001 is not", () => {
    expect(mergeReasons(stat({ additions: 600, deletions: 400 }), limits)).toEqual([]);
    expect(mergeReasons(stat({ additions: 600, deletions: 401 }), limits)).toEqual(["lines"]);
  });

  it("counts files: 25 is fine, 26 is not", () => {
    expect(mergeReasons(stat({ files: 25 }), limits)).toEqual([]);
    expect(mergeReasons(stat({ files: 26 }), limits)).toEqual(["files"]);
  });

  it("names every path rule, in the fixed order", () => {
    const all = mergeReasons(
      stat({
        files: 40,
        additions: 5000,
        paths: [
          "AGENTS.md",
          "db/migrations/0001.sql",
          ".env",
          ".github/workflows/ci.yml",
          "package.json",
        ],
        packageScriptsChanged: true,
      }),
      limits,
    );
    expect(all).toEqual([
      "lines",
      "files",
      "ci",
      "publish_guard",
      "package_scripts",
      "sensitive_file",
      "migration",
      "agent_config",
    ]);
  });

  it("treats .gitmodules, .gitattributes and .envrc in any folder as sensitive", () => {
    for (const p of [".gitmodules", "sub/.gitattributes", "a/b/.envrc"])
      expect(mergeReasons(stat({ paths: [p] }), limits)).toEqual(["sensitive_file"]);
  });

  it("treats a new symbolic link as sensitive: a .github that points at ci/ (review m2)", () => {
    const linked = stat({ paths: [".github", "ci/workflows/x.yml"], symlinks: [".github"] });
    expect(mergeReasons(linked, limits)).toEqual(["sensitive_file"]);
    expect(mergeReasons(stat({ paths: ["ci/workflows/x.yml"] }), limits)).toEqual([]);
  });

  it("knows the migration folders and schema files", () => {
    for (const p of [
      "migrations/1.sql",
      "packages/db/drizzle/0001.sql",
      "db/migrate/2024_x.rb",
      "alembic/versions/abc.py",
      "prisma/schema.prisma",
      "sql/schema.sql",
    ])
      expect(mergeReasons(stat({ paths: [p] }), limits)).toEqual(["migration"]);
  });

  it("names the publish guard's own paths (hooks, package-manager config)", () => {
    expect(mergeReasons(stat({ paths: [".husky/pre-commit"] }), limits)).toEqual(["publish_guard"]);
    expect(mergeReasons(stat({ paths: [".npmrc"] }), limits)).toContain("publish_guard");
  });
});
