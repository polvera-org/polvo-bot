// The host's guard on a fix commit (#256): what a fix's own patch removes that a fix may not.
import { describe, expect, it } from "vitest";

import {
  fixGuard,
  guardCounts,
  guardDetails,
  isTestFile,
  type GuardViolation,
} from "../src/fix-guard.js";

/** One file's `git diff -U0 -M` section: removed and added lines in one hunk. */
function file(path: string, o: { del?: string[]; add?: string[]; deleted?: boolean } = {}): string {
  const del = o.del ?? [];
  const add = o.add ?? [];
  const head = o.deleted
    ? `diff --git a/${path} b/${path}\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/${path}\n+++ /dev/null\n`
    : `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n`;
  return (
    head +
    `@@ -1,${del.length} +1,${add.length} @@ function context() {\n` +
    del.map((l) => `-${l}\n`).join("") +
    add.map((l) => `+${l}\n`).join("")
  );
}

describe("test files", () => {
  it.each([
    "test/a.ts",
    "apps/api/test/contract/github.test.ts",
    "src/__tests__/x.js",
    "spec/models/user_spec.rb",
    "e2e/login.ts",
    "packages/x/tests/util.py",
    "src/a.test.tsx",
    "src/a.spec.ts",
    "pkg/server_test.go",
    "test_views.py",
    "lib/test_views.py",
  ])("%s is a test file", (p) => expect(isTestFile(p)).toBe(true));
  it.each(["src/testing.ts", "src/latest.ts", "contest/a.ts", "README.md", "src/attest.py"])(
    "%s is not",
    (p) => expect(isTestFile(p)).toBe(false),
  );
});

describe("fixGuard", () => {
  it("a deleted test file", () => {
    const v = fixGuard(file("test/a.test.ts", { deleted: true, del: ['it("works", () => {});'] }));
    // The file is the violation: its tests and assertions are not listed one by one.
    expect(v).toEqual([{ kind: "test_file_deleted", path: "test/a.test.ts", what: null }]);
  });

  it("a renamed test file is not a deletion", () => {
    const patch =
      "diff --git a/test/a.test.ts b/test/b.test.ts\nsimilarity index 100%\nrename from test/a.test.ts\nrename to test/b.test.ts\n";
    expect(fixGuard(patch)).toEqual([]);
  });

  it("a renamed test file whose content changed a little is not a deletion either", () => {
    const patch =
      "diff --git a/test/a.test.ts b/test/b.test.ts\nsimilarity index 90%\nrename from test/a.test.ts\nrename to test/b.test.ts\nindex 1..2 100644\n--- a/test/a.test.ts\n+++ b/test/b.test.ts\n@@ -3 +3 @@\n-  expect(x).toBe(1);\n+  expect(x).toBe(2);\n";
    expect(fixGuard(patch)).toEqual([]);
  });

  it("a removed test, by title", () => {
    const v = fixGuard(
      file("src/a.test.ts", { del: ['  it("refuses a member", async () => {', "  });"] }),
    );
    expect(v).toEqual([{ kind: "test_removed", path: "src/a.test.ts", what: "refuses a member" }]);
  });

  it.each([
    ["describe('the owner', () => {", "the owner"],
    ["test(`templated`, () => {", "templated"],
    ["def test_refuses_member(client):", "test_refuses_member"],
    ["    async def test_async_case(self):", "test_async_case"],
    ["func TestRefusesMember(t *testing.T) {", "TestRefusesMember"],
  ])("a removed declaration: %s", (line, what) => {
    const v = fixGuard(file("tests/x_test.py", { del: [line] }));
    expect(v).toEqual([{ kind: "test_removed", path: "tests/x_test.py", what }]);
  });

  it("a removed #[test] in a test file", () => {
    const v = fixGuard(file("tests/it.rs", { del: ["#[test]", "fn refuses() {"] }));
    expect(v).toEqual([{ kind: "test_removed", path: "tests/it.rs", what: "refuses" }]);
  });

  it("a test whose title is unchanged and whose assertion changed value is fine", () => {
    const patch = file("test/a.test.ts", {
      del: ['it("counts", () => {', "  expect(count()).toBe(1);"],
      add: ['it("counts", () => {', "  expect(count()).toBe(2);"],
    });
    expect(fixGuard(patch)).toEqual([]);
  });

  it("a test moved to another file is fine", () => {
    const patch =
      file("test/a.test.ts", { del: ['it("moves", () => {', "  expect(1).toBe(1);"] }) +
      file("test/b.test.ts", { add: ['it("moves", () => {', "  expect(1).toBe(1);"] });
    expect(fixGuard(patch)).toEqual([]);
  });

  it.each([
    'it.skip("works", () => {',
    'describe.skip("all", () => {',
    'it.todo("later");',
    'xit("works", () => {',
    'xdescribe("all", () => {',
    "@pytest.mark.skip(reason='flaky')",
    '  t.Skip("later")',
    "#[ignore]",
  ])("a skipped test: %s", (line) => {
    const v = fixGuard(file("test/a.test.ts", { add: [line] }));
    expect(v).toEqual([{ kind: "test_skipped", path: "test/a.test.ts", what: null }]);
  });

  it("a skip outside a test file is not a test skipped", () => {
    expect(fixGuard(file("src/a.ts", { add: ["list.skip(2);"] }))).toEqual([]);
  });

  it("fewer assertions in a test file", () => {
    const v = fixGuard(
      file("test/a.test.ts", {
        del: ["  expect(a).toBe(1);", "  expect(b).toBe(2);", "  assert.equal(c, 3);"],
        add: ["  expect(a).toBe(1);"],
      }),
    );
    expect(v).toEqual([{ kind: "assertions_removed", path: "test/a.test.ts", what: null }]);
  });

  it("a removed permission check", () => {
    const v = fixGuard(
      file("apps/api/src/modules/github/github.routes.ts", {
        del: ["    await requireSpaceOwner(req, space);"],
      }),
    );
    expect(v).toEqual([
      {
        kind: "permission_check_removed",
        path: "apps/api/src/modules/github/github.routes.ts",
        what: "requireSpaceOwner",
      },
    ]);
  });

  it.each([
    ["if (!isAdmin(user)) throw new Error();", "isAdmin"],
    ["hasPermission(user, 'x')", "hasPermission"],
    ["canAccess(member)", "canAccess"],
    ["ensureAuthenticated(req)", "ensureAuthenticated"],
    ["authorize(req, 'write');", "authorize"],
    ["return reply.forbidden();", "forbidden"],
    ["checkRole(user, 'admin')", "checkRole"],
    ["mustBeMember(team, user)", "mustBeMember"],
    ["verifyAccess(token)", "verifyAccess"],
  ])("a removed permission identifier: %s", (line, what) => {
    const v = fixGuard(file("src/routes.ts", { del: [line] }));
    expect(v.map((x) => [x.kind, x.what])).toEqual([["permission_check_removed", what]]);
  });

  it("a permission call moved from one file to another is fine", () => {
    const patch =
      file("src/a.ts", { del: ["  await requireSpaceOwner(req, space);"] }) +
      file("src/http/guard.ts", { add: ["  await requireSpaceOwner(req, space);"] });
    expect(fixGuard(patch)).toEqual([]);
  });

  it("a permission identifier removed from a test file is not a check removed", () => {
    const patch = file("test/a.test.ts", {
      del: ["  const isAdmin = true;"],
      add: ["  const admin = true;"],
    });
    expect(fixGuard(patch)).toEqual([]);
  });

  it("words that only contain a permission name are not one", () => {
    const patch = file("src/a.ts", {
      del: ["const isOwnerless = null; // checkbox", "authorizedKeys.push(k);"],
    });
    expect(fixGuard(patch)).toEqual([]);
  });

  it("the #218 case: a removed owner check and its two tests", () => {
    const patch =
      file("apps/api/src/modules/github/github.routes.ts", {
        del: ["      await requireSpaceOwner(req, ctx, space);"],
      }) +
      file("apps/api/test/contract/github.test.ts", {
        del: [
          '  it("Try again is refused to a member", async () => {',
          "    expect(res.status).toBe(403);",
          "  });",
          '  it("Try again works for the owner", async () => {',
          "    expect(res.status).toBe(200);",
          "  });",
        ],
      });
    const v = fixGuard(patch);
    expect(v).toEqual(
      expect.arrayContaining([
        {
          kind: "permission_check_removed",
          path: "apps/api/src/modules/github/github.routes.ts",
          what: "requireSpaceOwner",
        },
        {
          kind: "test_removed",
          path: "apps/api/test/contract/github.test.ts",
          what: "Try again is refused to a member",
        },
        {
          kind: "test_removed",
          path: "apps/api/test/contract/github.test.ts",
          what: "Try again works for the owner",
        },
      ]),
    );
  });

  it("a clean fix and an empty patch give nothing", () => {
    expect(fixGuard("")).toEqual([]);
    expect(fixGuard(file("src/a.ts", { del: ["const a = 1;"], add: ["const a = 2;"] }))).toEqual(
      [],
    );
  });

  it("hunk headers and file headers are not lines of the change", () => {
    // `---`/`+++` file lines and the `@@` context name a test or a check without changing one.
    const patch =
      "diff --git a/src/requireOwner.ts b/src/requireOwner.ts\nindex 1..2 100644\n--- a/src/requireOwner.ts\n+++ b/src/requireOwner.ts\n@@ -3 +3 @@ export function requireOwner() {\n-  const a = 1;\n+  const a = 2;\n";
    expect(fixGuard(patch)).toEqual([]);
  });

  it("a file path with spaces or quotes is read", () => {
    const patch =
      'diff --git "a/test/my \\"x\\".test.ts" "b/test/my \\"x\\".test.ts"\ndeleted file mode 100644\nindex 1..0\n--- "a/test/my \\"x\\".test.ts"\n+++ /dev/null\n@@ -1 +0,0 @@\n-it("a", () => {});\n';
    expect(fixGuard(patch).map((v) => [v.kind, v.path])).toContainEqual([
      "test_file_deleted",
      'test/my "x".test.ts',
    ]);
  });
});

describe("guard texts", () => {
  const vs: GuardViolation[] = [
    { kind: "permission_check_removed", path: "src/routes.ts", what: "requireSpaceOwner" },
    { kind: "test_removed", path: "test/a.test.ts", what: "refuses a member" },
    { kind: "test_removed", path: "test/a.test.ts", what: "works for the owner" },
    { kind: "assertions_removed", path: "test/a.test.ts", what: null },
  ];

  it("for GitHub: paths and counts, no title or name", () => {
    const text = guardCounts(vs);
    expect(text).toBe(
      "src/routes.ts: 1 permission check removed; test/a.test.ts: 2 tests removed, fewer assertions",
    );
    expect(text).not.toContain("requireSpaceOwner");
    expect(text).not.toContain("refuses a member");
  });

  it("for the ledger: what was removed, by name", () => {
    expect(guardDetails(vs)).toBe(
      'src/routes.ts: permission check requireSpaceOwner removed; test/a.test.ts: test "refuses a member" removed, test "works for the owner" removed, fewer assertions',
    );
  });

  it("lists ten files at most", () => {
    const many = Array.from({ length: 12 }, (_, i): GuardViolation => ({
      kind: "test_file_deleted",
      path: `test/${i}.test.ts`,
      what: null,
    }));
    expect(guardCounts(many)).toMatch(/test\/9\.test\.ts: test file deleted; and 2 more files$/);
    expect(guardDetails(many)).toMatch(/; and 2 more files$/);
  });
});
