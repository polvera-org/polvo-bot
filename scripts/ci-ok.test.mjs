// node --test scripts/ci-ok.test.mjs
// The one CI status (ci-ok.mjs): green only when the scope succeeded and every job succeeded or
// was legitimately skipped. Every other combination is red, including a job the scope asked for
// that was skipped, and a needs context that is missing or malformed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, test } from "node:test";
import { EXPECTED, summary, verdict } from "./ci-ok.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);

const GROUPS = JSON.stringify([{ name: "frontend", id: "frontend" }]);
/** A scope that asks for everything. */
const ALL = {
  code: "true",
  lint_root: "true",
  groups: GROUPS,
  isolation: "true",
  scripts: "true",
  macos: "true",
  image: "true",
  audit: "true",
};
/** A scope that asks for nothing (documentation only). */
const NONE = {
  code: "false",
  lint_root: "false",
  groups: "[]",
  isolation: "false",
  scripts: "false",
  macos: "false",
  image: "false",
  audit: "false",
};

/** needs, with every gated job at `result` unless overridden. */
function needs(outputs, result, overrides = {}) {
  const n = { scope: { result: "success", outputs } };
  for (const job of Object.keys(EXPECTED)) n[job] = { result, outputs: {} };
  for (const [job, r] of Object.entries(overrides)) {
    if (r === undefined) delete n[job];
    else n[job] = { result: r, outputs: {} };
  }
  return n;
}

const failing = (v) => v.rows.filter((r) => !r.ok).map((r) => r.job);

describe("green", () => {
  test("everything asked for, everything succeeded", () => {
    assert.equal(verdict(needs(ALL, "success")).ok, true);
  });

  test("documentation only: every job skipped", () => {
    assert.equal(verdict(needs(NONE, "skipped")).ok, true);
  });

  test("a job that ran although not asked for is fine", () => {
    assert.equal(verdict(needs(NONE, "skipped", { scripts: "success" })).ok, true);
  });

  test("audit skipped where the scope did not ask for it (a pull request) does not matter", () => {
    assert.equal(
      verdict(needs({ ...ALL, audit: "false" }, "success", { audit: "skipped" })).ok,
      true,
    );
  });

  test("a scope without an audit output (ci.yml before it reads one): audit is not required", () => {
    const { audit: _, ...old } = ALL;
    assert.equal(verdict(needs(old, "success", { audit: "skipped" })).ok, true);
    assert.equal(verdict(needs(old, "success")).ok, true);
    assert.deepEqual(failing(verdict(needs(old, "success", { audit: "failure" }))), ["audit"]);
  });

  test("only root lint asked for: static must run, nothing else", () => {
    const o = { ...NONE, lint_root: "true", scripts: "true" };
    assert.equal(verdict(needs(o, "skipped", { static: "success", scripts: "success" })).ok, true);
    assert.deepEqual(failing(verdict(needs(o, "skipped", { scripts: "success" }))), ["static"]);
  });
});

test("the image build is a gated job", () => {
  assert.ok("image" in EXPECTED);
  assert.deepEqual(failing(verdict(needs({ ...NONE, image: "true" }, "skipped"))), ["image"]);
});

test("audit is a gated job: skipped although the scope asked for it is red", () => {
  assert.ok("audit" in EXPECTED);
  const v = verdict(needs({ ...NONE, audit: "true" }, "skipped"));
  assert.deepEqual(failing(v), ["audit"]);
  assert.match(v.rows.find((r) => r.job === "audit").why, /asked for it/);
  assert.equal(
    verdict(needs({ ...NONE, audit: "true" }, "skipped", { audit: "success" })).ok,
    true,
  );
});

describe("red", () => {
  for (const result of ["failure", "cancelled"]) {
    for (const job of Object.keys(EXPECTED)) {
      test(`${job} ${result}`, () => {
        const v = verdict(needs(ALL, "success", { [job]: result }));
        assert.equal(v.ok, false);
        assert.deepEqual(failing(v), [job]);
      });
    }
  }

  for (const result of ["failure", "cancelled", "skipped"]) {
    test(`scope ${result}, every other job skipped`, () => {
      const n = needs({}, "skipped");
      n.scope = { result, outputs: {} };
      const v = verdict(n);
      assert.equal(v.ok, false);
      assert.deepEqual(failing(v), ["scope"]);
    });
  }

  test("scope missing from needs", () => {
    const n = needs(ALL, "success");
    delete n.scope;
    assert.equal(verdict(n).ok, false);
  });

  for (const job of Object.keys(EXPECTED)) {
    test(`${job} skipped although the scope asked for it`, () => {
      const v = verdict(needs(ALL, "success", { [job]: "skipped" }));
      assert.equal(v.ok, false);
      assert.deepEqual(failing(v), [job]);
      assert.match(v.rows.find((r) => r.job === job).why, /asked for it/);
    });

    test(`${job} missing from needs`, () => {
      const v = verdict(needs(ALL, "success", { [job]: undefined }));
      assert.equal(v.ok, false);
      assert.deepEqual(failing(v), [job]);
    });
  }

  test("an unknown result counts as red", () => {
    assert.equal(verdict(needs(ALL, "success", { test: "neutral" })).ok, false);
  });

  test("unreadable groups with test skipped: red", () => {
    const v = verdict(needs({ ...NONE, groups: "not json" }, "skipped"));
    assert.deepEqual(failing(v), ["test"]);
  });

  test("no needs context at all", () => {
    for (const n of [undefined, null, [], "x"]) assert.equal(verdict(n).ok, false);
  });
});

test("the summary names the verdict and each failing reason", () => {
  const md = summary(verdict(needs(ALL, "success", { test: "failure" })));
  assert.match(md, /^### ci ok: red/);
  assert.match(md, /\| test \| failure \| \*\*failure\*\* \|/);
});

describe("the CLI", () => {
  const cli = (env) => {
    try {
      return {
        code: 0,
        out: execFileSync("node", [path.join(here, "ci-ok.mjs")], {
          env: { ...process.env, GITHUB_STEP_SUMMARY: "", ...env },
          encoding: "utf8",
        }),
      };
    } catch (err) {
      return { code: err.status, out: err.stdout };
    }
  };

  test("exits 0 when green, 1 when red", () => {
    assert.equal(cli({ NEEDS: JSON.stringify(needs(ALL, "success")) }).code, 0);
    const red = cli({ NEEDS: JSON.stringify(needs(ALL, "success", { test: "cancelled" })) });
    assert.equal(red.code, 1);
    assert.match(red.out, /FAIL test: cancelled/);
  });

  test("a missing or broken NEEDS is red", () => {
    assert.equal(cli({ NEEDS: "" }).code, 1);
    assert.equal(cli({ NEEDS: "{" }).code, 1);
  });
});
