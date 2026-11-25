// node --test scripts/checks.test.mjs
// pnpm checks (checks.mjs): the plan (packages, jobs, vitest arguments, order), the concurrency
// pool, and the summary. The commands it runs are not run here.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
  PG_IMAGE,
  defaultMemoryMb,
  longestFirst,
  parseLimit,
  pickPackages,
  pool,
  readReport,
  suiteRows,
  summaryText,
  testJobs,
  usesDb,
  vitestArgs,
  withoutRef,
} from "./checks.mjs";

const PACKAGES = [
  { name: "@polvo/engine", path: "packages/engine", db: true },
  { name: "@polvo/ui", path: "packages/ui", db: false },
  { name: "@polvo/plugin-github", path: "packages/plugins/github", db: true },
];

describe("plan", () => {
  test("database suites: @polvo/db itself and every package that depends on it", () => {
    assert.equal(usesDb({ name: "@polvo/db" }), true);
    assert.equal(usesDb({ name: "x", devDependencies: { "@polvo/db": "workspace:*" } }), true);
    assert.equal(usesDb({ name: "x", dependencies: { "@polvo/ui": "workspace:*" } }), false);
  });

  test("--only takes a name, a folder or the name's last part", () => {
    const pick = (...w) => pickPackages(PACKAGES, w).map((p) => p.name);
    assert.deepEqual(pick("@polvo/ui"), ["@polvo/ui"]);
    assert.deepEqual(pick("packages/engine/"), ["@polvo/engine"]);
    assert.deepEqual(pick("github", "engine", "@polvo/engine"), [
      "@polvo/plugin-github",
      "@polvo/engine",
    ]);
    assert.throws(() => pick("nope"), /no such package/);
  });

  test("jobs: per backend for database suites, shards, one serial job on the first backend", () => {
    const jobs = testJobs(PACKAGES, {
      backends: ["pg", "sqlite"],
      shards: { "@polvo/engine": 2 },
      serial: { "@polvo/engine": ["test/slow/"] },
    });
    assert.deepEqual(
      jobs.map((j) => [j.id, j.backend, j.shard, j.lane]),
      [
        ["engine-pg-1of2", "pg", "1/2", "parallel"],
        ["engine-pg-2of2", "pg", "2/2", "parallel"],
        ["engine-sqlite-1of2", "sqlite", "1/2", "parallel"],
        ["engine-sqlite-2of2", "sqlite", "2/2", "parallel"],
        ["engine-pg-serial", "pg", "", "serial"],
        ["ui", null, "", "parallel"],
        ["plugin-github-pg", "pg", "", "parallel"],
        ["plugin-github-sqlite", "sqlite", "", "parallel"],
      ],
    );
    const sqliteOnly = testJobs(PACKAGES, {
      backends: ["sqlite"],
      shards: {},
      serial: { "@polvo/engine": ["test/slow/"], "@polvo/ui": ["test/slow/"] },
    });
    assert.deepEqual(
      sqliteOnly.map((j) => j.id),
      ["engine-sqlite", "engine-sqlite-serial", "ui", "ui-serial", "plugin-github-sqlite"],
    );
  });

  test("vitest arguments: the parallel lane excludes the serial paths, the serial lane runs only them", () => {
    const base = { pkg: "@polvo/engine", dir: "packages/engine", backend: "pg" };
    const par = vitestArgs(
      { ...base, shard: "1/3", lane: "parallel" },
      { workers: 2, report: "r.json" },
    );
    assert.deepEqual(par.slice(0, 3), ["run", "--maxWorkers=2", "--shard=1/3"]);
    assert.ok(par.includes("--exclude=test/sandbox/**"));
    assert.ok(par.includes("--outputFile.json=r.json"));
    const ser = vitestArgs(
      { ...base, shard: "", lane: "serial" },
      { workers: 2, report: "r.json" },
    );
    assert.ok(ser.includes("--passWithNoTests") && ser.includes("test/sandbox/"));
    assert.ok(!ser.some((a) => a.startsWith("--exclude") || a.startsWith("--shard")));
  });

  test("longest first, ties in input order", () => {
    const jobs = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    const est = { a: 10, b: 50, c: 10, d: 30 };
    assert.deepEqual(
      longestFirst(jobs, (j) => est[j.id]).map((j) => j.id),
      ["b", "d", "a", "c"],
    );
  });
});

describe("pool", () => {
  const job = (id, log, { ms = 5, status = "passed", after } = {}) => ({
    id,
    after,
    run: async () => {
      log.push(`+${id}`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`-${id}`);
      if (status === "throw") throw new Error("boom");
      return { status };
    },
  });

  test("never more than the cap at once; all run", async () => {
    let now = 0;
    let peak = 0;
    const jobs = Array.from({ length: 7 }, (_, i) => ({
      id: `j${i}`,
      run: async () => {
        peak = Math.max(peak, ++now);
        await new Promise((r) => setTimeout(r, 3 + (i % 3)));
        now--;
        return { status: "passed" };
      },
    }));
    const results = await pool(jobs, 3);
    assert.equal(results.size, 7);
    assert.equal(peak, 3);
  });

  test("a job waits for its after; a failed dependency skips it; a throw is a failure", async () => {
    const log = [];
    const results = await pool(
      [
        job("build", log, { ms: 20, status: "failed" }),
        job("needs", log, { after: ["build"] }),
        job("free", log),
        job("bad", log, { status: "throw" }),
      ],
      4,
    );
    assert.equal(results.get("needs").status, "skipped");
    assert.match(results.get("needs").why, /build/);
    assert.ok(!log.includes("+needs"));
    assert.ok(log.indexOf("+free") < log.indexOf("-build"), "free started while build ran");
    assert.equal(results.get("bad").status, "failed");
  });

  test("an unknown dependency does not hang", async () => {
    const results = await pool([job("x", [], { after: ["missing"] })], 2);
    assert.equal(results.get("x").status, "skipped");
  });
});

describe("summary", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "checks-test-"));
  after(() => rmSync(tmp, { recursive: true, force: true }));

  test("counts from vitest's JSON report; missing or broken is null", () => {
    const file = path.join(tmp, "r.json");
    writeFileSync(
      file,
      JSON.stringify({
        numPassedTests: 5,
        numFailedTests: 1,
        numPendingTests: 2,
        numTodoTests: 1,
        testResults: [
          { name: "/repo/packages/engine/test/a.test.ts", status: "passed" },
          { name: "/repo/packages/engine/test/b.test.ts", status: "failed" },
        ],
      }),
    );
    assert.deepEqual(readReport(file, "/repo/packages/engine"), {
      passed: 5,
      failed: 1,
      skipped: 3,
      files: 2,
      failedFiles: ["test/b.test.ts"],
    });
    assert.equal(readReport(path.join(tmp, "none.json"), tmp), null);
    writeFileSync(path.join(tmp, "bad.json"), "{");
    assert.equal(readReport(path.join(tmp, "bad.json"), tmp), null);
  });

  const jobs = [
    { id: "build", kind: "static", status: "passed", secs: 40 },
    {
      id: "engine-pg-1of2",
      kind: "test",
      pkg: "@polvo/engine",
      backend: "pg",
      status: "passed",
      secs: 100,
      counts: { passed: 10, failed: 0, skipped: 1 },
    },
    {
      id: "engine-pg-2of2",
      kind: "test",
      pkg: "@polvo/engine",
      backend: "pg",
      status: "failed",
      secs: 90,
      counts: { passed: 4, failed: 1, skipped: 0 },
    },
    {
      id: "ui",
      kind: "test",
      pkg: "@polvo/ui",
      backend: null,
      status: "passed",
      secs: 30,
      counts: { passed: 7, failed: 0, skipped: 0 },
    },
  ];

  test("shards and lanes add up per package and backend", () => {
    assert.deepEqual(suiteRows(jobs), [
      { pkg: "@polvo/engine", by: { pg: { passed: 14, failed: 1, skipped: 1, ok: false } } },
      { pkg: "@polvo/ui", by: { "no db": { passed: 7, failed: 0, skipped: 0, ok: true } } },
    ]);
  });

  test("the text has the stages, the jobs, the suites, the re-runs and the verdict", () => {
    const text = summaryText({
      id: "x",
      head: "abc fix",
      mode: "all",
      stages: [{ name: "parallel", secs: 125 }],
      jobs,
      reruns: [{ job: "engine-pg-2of2", file: "test/b.test.ts", alone: "passed" }],
      cpus: 2,
      cap: 2,
      workers: 2,
      load: { peak: 3.5, end: 1 },
      runDir: "/r",
      ok: false,
      totalSecs: 130,
    });
    assert.match(text, /parallel\s+2m05s/);
    assert.match(text, /engine-pg-2of2\s+failed/);
    assert.match(text, /@polvo\/engine\s+14\/1\/1 FAIL/);
    assert.match(text, /passes alone .* test\/b\.test\.ts/);
    assert.match(text, /RED\s+total 2m10s/);
  });
});

describe("limit and launcher", () => {
  const LAUNCHER = readFileSync(new URL("../deploy/checks/polvo-checks", import.meta.url), "utf8");

  test("memory: the share, at most all but 1 GB; half with priority; none without a limit", () => {
    // The check host: 7935 MB. 90% would leave the app 0.8 GB.
    assert.equal(defaultMemoryMb(parseLimit("90%"), 7935), 6911);
    assert.equal(defaultMemoryMb(parseLimit("20%"), 7935), 1587);
    assert.equal(defaultMemoryMb(parseLimit("priority"), 7935), 3967);
    assert.equal(defaultMemoryMb(parseLimit("none"), 7935), null);
    assert.equal(defaultMemoryMb(parseLimit("100%"), 1024), 256);
  });

  test("--ref is dropped in both forms for the checked-out ref's own run", () => {
    assert.deepEqual(withoutRef(["--ref", "origin/x", "--all", "--ref=y", "--only", "db"]), [
      "--all",
      "--only",
      "db",
    ]);
  });

  test("the launcher starts the same Postgres image and computes the same memory ceiling", () => {
    assert.ok(LAUNCHER.includes(`PG_IMAGE="${PG_IMAGE}"`));
    assert.match(LAUNCHER, /if \(m > t - 1024\) m = t - 1024/);
  });

  test("the launcher drops to the checks user without new privileges, and refuses --dir and --lock", () => {
    assert.match(LAUNCHER, /setpriv --reuid="\$user" .*--no-new-privs/);
    assert.match(LAUNCHER, /--dir \| --lock\) die/);
  });
});
