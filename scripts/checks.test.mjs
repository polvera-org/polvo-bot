// node --test scripts/checks.test.mjs
// pnpm checks (checks.mjs): the plan (packages, jobs, vitest arguments, order), the concurrency
// pool, and the summary. The commands it runs are not run here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants as fsConstants,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
  JOB_MB,
  NARROWED,
  PG_IMAGE,
  SHARDS,
  WORKER_MB,
  askForPostgres,
  defaultMemoryMb,
  longestFirst,
  parseLimit,
  parseShards,
  pickPackages,
  pool,
  readReport,
  hostTokens,
  sizing,
  staticConcurrency,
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

  test("a step narrows engine, api and web to the tests the change reaches; others run whole", () => {
    const pkgs = [
      { name: "@polvo/engine", path: "packages/engine", db: true },
      { name: "@polvo/web", path: "apps/web", db: false },
      { name: "@polvo/kernel", path: "packages/kernel", db: false },
    ];
    const jobs = testJobs(pkgs, {
      backends: ["sqlite"],
      shards: { "@polvo/engine": 2 },
      serial: { "@polvo/engine": ["test/sandbox/"] },
      changed: "abc123",
    });
    assert.deepEqual(
      jobs.map((j) => [j.id, j.changed ?? null]),
      [
        ["engine-sqlite-1of2", "abc123"],
        ["engine-sqlite-2of2", "abc123"],
        ["engine-sqlite-serial", "abc123"],
        ["web", "abc123"],
        ["kernel", null],
      ],
    );
    assert.deepEqual(NARROWED, ["@polvo/engine", "@polvo/api", "@polvo/web"]);
    const par = vitestArgs(jobs[0], { workers: 3, report: "r.json" });
    assert.ok(par.includes("--changed=abc123") && par.includes("--passWithNoTests"));
    assert.ok(par.includes("--shard=1/2") && par.includes("--exclude=test/sandbox/**"));
    const ser = vitestArgs(jobs[2], { workers: 3, report: "r.json" });
    assert.ok(ser.includes("--changed=abc123") && ser.includes("test/sandbox/"));
    assert.equal(ser.filter((a) => a === "--passWithNoTests").length, 1);
    const whole = vitestArgs(jobs[4], { workers: 3, report: "r.json" });
    assert.ok(!whole.some((a) => a.startsWith("--changed") || a === "--passWithNoTests"));
    // No commit to compare with: nothing is narrowed.
    assert.ok(testJobs(pkgs, { backends: ["sqlite"], shards: {} }).every((j) => !j.changed));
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
    assert.match(text, /RED\s+scope full\s+total 2m10s/);
    assert.doesNotMatch(text, /STEP CHECK/);
  });

  test("a step run says plainly that it is not a full pass, and what it narrowed", () => {
    const text = summaryText({
      id: "x",
      head: "abc fix",
      mode: "changed (affected)",
      scope: "step",
      reasons: ["merge base with abc"],
      narrowed: ["@polvo/engine: only the test files related to the files changed since abc"],
      stages: [],
      jobs: [],
      cpus: 16,
      cap: 8,
      workers: 3,
      shards: { "@polvo/engine": 4 },
      slots: 3,
      runDir: "/r",
      ok: true,
      totalSecs: 75,
    });
    assert.match(text, /scope step\s+mode changed \(affected\)/);
    assert.match(text, /STEP CHECK, NOT A FULL PASS/);
    assert.match(text, /narrowed: @polvo\/engine: only the test files related/);
    assert.match(text, /shards engine 4; the 3 slots share 8 jobs at once/);
    assert.match(text, /GREEN\s+scope step: not a full check\s+total 1m15s/);
  });
});

describe("sizing", () => {
  test("the 2-vCPU host at 90% keeps its measured plan: 2 jobs, 2 workers, engine in 3, api in 2", () => {
    assert.deepEqual(sizing({ cpus: 1.8, memoryMb: 6911 }), { cap: 2, workers: 2, shards: SHARDS });
    // A small share: one job, one worker, no shards.
    assert.deepEqual(sizing({ cpus: 0.4, memoryMb: 1587 }), { cap: 1, workers: 1, shards: {} });
  });

  test("a big host: more jobs, 3 workers, the big suites in more shards, within the memory", () => {
    // 16 threads, as measured green on one: 8 jobs of 3 workers, engine, api and web in 3 each.
    const big = sizing({ cpus: 16, memoryMb: 28677 });
    assert.deepEqual(big, {
      cap: 8,
      workers: 3,
      shards: { "@polvo/engine": 3, "@polvo/api": 3, "@polvo/web": 3 },
    });
    // The memory caps the jobs.
    const tight = sizing({ cpus: 16, memoryMb: 4000 });
    assert.equal(tight.cap, Math.floor(4000 / (JOB_MB + 3 * WORKER_MB)));
    assert.ok(tight.shards["@polvo/engine"] >= SHARDS["@polvo/engine"]);
    assert.ok(sizing({ cpus: 32, memoryMb: null }).shards["@polvo/web"] >= 4);
  });

  test("--cap, --workers and --shards win; one job at a time has no shards", () => {
    assert.deepEqual(sizing({ cpus: 16, memoryMb: 1000, cap: 12, workers: 4, shards: { "@polvo/api": 6 } }), {
      cap: 12,
      workers: 4,
      shards: { "@polvo/api": 6 },
    });
    assert.deepEqual(sizing({ cpus: 16, memoryMb: null, cap: 1 }).shards, {});
    assert.deepEqual(parseShards("engine=6,@polvo/api=4,web=2"), {
      "@polvo/engine": 6,
      "@polvo/api": 4,
      "@polvo/web": 2,
    });
    assert.throws(() => parseShards("engine=0"), /like engine=6/);
    // Typecheck and lint: one package at a time on the small host, up to 4 on a big one.
    assert.deepEqual([1, 2, 3, 4, 8, 12].map(staticConcurrency), [1, 1, 1, 2, 4, 4]);
    assert.throws(() => parseShards("engine"), /like engine=6/);
  });
});

describe("host tokens", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "checks-tokens-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("runs share n tokens: one run's waiters get them in order as the other's are released", async () => {
    const a = hostTokens(path.join(dir, "share"), 2, { pid: 101, alive: () => true, pollMs: 5 });
    const b = hostTokens(path.join(dir, "share"), 2, { pid: 202, alive: () => true, pollMs: 5 });
    const a1 = await a.acquire();
    const a2 = await a.acquire();
    const order = [];
    const b1 = b.acquire().then((r) => (order.push("b1"), r));
    const b2 = b.acquire().then((r) => (order.push("b2"), r));
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(order, [], "both tokens are a's");
    a1();
    const rb1 = await b1;
    assert.deepEqual(order, ["b1"]);
    a2();
    const rb2 = await b2;
    assert.deepEqual(order, ["b1", "b2"]);
    rb1();
    rb1(); // twice is once
    rb2();
    assert.deepEqual(readdirSync(path.join(dir, "share")), []);
  });

  test("a token whose run is gone is taken over; releaseAll drops this run's", async () => {
    const d = path.join(dir, "stale");
    const dead = hostTokens(d, 1, { pid: 303, alive: () => true });
    await dead.acquire();
    // 303 is gone now (it never released).
    const live = hostTokens(d, 1, { pid: 404, alive: (p) => p !== 303, pollMs: 5 });
    await live.acquire();
    assert.equal(readFileSync(path.join(d, "0"), "utf8"), "404\n");
    live.releaseAll();
    assert.deepEqual(readdirSync(d), []);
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
    // All but the host's reserve (RESERVE_MB, 1024 unless set), as defaultMemoryMb.
    assert.match(LAUNCHER, /if \(m > t - r\) m = t - r/);
    assert.match(LAUNCHER, /reserve=\$\{reserve:-1024\}/);
  });

  test("the launcher's slots: a lock, clone, temp folder and Postgres each; git as the checks user, hooks off", () => {
    assert.match(LAUNCHER, /exec 9<"\$lockf"/);
    assert.match(LAUNCHER, /if flock -n 9; then/);
    assert.match(LAUNCHER, /--label polvo-checks-slot="\$slot"/);
    assert.match(LAUNCHER, /docker ps -aq --filter label=polvo-checks-slot="\$slot"/);
    assert.match(LAUNCHER, /pg_request=\$BASE\/run\/pg-request-\$slot/);
    // Short: a test's gpg agent socket under it must fit 107 bytes.
    assert.match(LAUNCHER, /POLVO_CHECKS_TMP="\$BASE\/tmp\/\$slot"/);
    assert.match(LAUNCHER, /POLVO_CHECKS_LOCK="\$lock" POLVO_CHECKS_LOCKED="\$lock"/);
    assert.match(LAUNCHER, /as_user "\$CHECKS_USER" git -C "\$repo" -c core\.hooksPath=\/dev\/null/);
    assert.match(LAUNCHER, /checkout --quiet --force --detach "\$ref"/);
  });

  test("the launcher starts Postgres on request, through a FIFO only the checks group writes", () => {
    assert.match(LAUNCHER, /mkfifo -m 0600 "\$pg_request"/);
    assert.match(LAUNCHER, /chmod 0620 "\$pg_request"/);
    // Root reads one byte and nothing else of what the checks user wrote.
    assert.match(LAUNCHER, /read -r -n 1 -u 8 _/);
    assert.match(LAUNCHER, /POLVO_CHECKS_PG_REQUEST="\$pg_request" POLVO_CHECKS_PG_ANSWER="\$pg_answer"/);
    // It tells a checks.mjs that asks from an older one by this name in its source.
    const SELF = readFileSync(new URL("./checks.mjs", import.meta.url), "utf8");
    assert.match(LAUNCHER, /\*POLVO_CHECKS_PG_REQUEST\*\) return 0/);
    assert.ok(SELF.includes("process.env.POLVO_CHECKS_PG_REQUEST"));
  });

  test("the launcher drops to the checks user without new privileges, and refuses --dir and --lock", () => {
    assert.match(LAUNCHER, /setpriv --reuid="\$user" .*--no-new-privs/);
    assert.match(LAUNCHER, /--dir \| --lock\) die/);
  });
});

describe("Postgres on request", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "checks-pg-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  let n = 0;
  /** A FIFO with a reader open (the launcher's side), and where the answer goes. */
  const channel = () => {
    n++;
    const request = path.join(dir, `pg-request-${n}`);
    const answer = path.join(dir, `pg-url-${n}`);
    execFileSync("mkfifo", [request]);
    const reader = openSync(request, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
    return { request, answer, reader };
  };
  const fast = { timeoutMs: 2000, pollMs: 10 };

  test("one byte into the FIFO, then the URL the launcher writes", async () => {
    const { request, answer, reader } = channel();
    const asked = askForPostgres(request, answer, fast);
    const buf = Buffer.alloc(16);
    assert.ok(readSync(reader, buf) >= 1);
    writeFileSync(answer, "postgres://polvo:polvo@127.0.0.1:5999\n");
    assert.equal(await asked, "postgres://polvo:polvo@127.0.0.1:5999");
    closeSync(reader);
  });

  test("the launcher's error is the job's error", async () => {
    const { request, answer, reader } = channel();
    const asked = askForPostgres(request, answer, fast);
    writeFileSync(answer, "error: docker run failed\n");
    await assert.rejects(asked, /could not start Postgres: error: docker run failed/);
    closeSync(reader);
  });

  test("no launcher on the other end fails at once, and no answer fails at the timeout", async () => {
    const lone = path.join(dir, "pg-request-lone");
    execFileSync("mkfifo", [lone]);
    await assert.rejects(askForPostgres(lone, path.join(dir, "none"), fast), /ENXIO/);
    const { request, reader } = channel();
    await assert.rejects(
      askForPostgres(request, path.join(dir, "never"), { timeoutMs: 50, pollMs: 10 }),
      /started no Postgres within/,
    );
    closeSync(reader);
  });
});

describe("the check host's mirror follows the default branch", () => {
  // setup.sh (at setup) and polvo-checks (at each mirror fetch) point the mirror's HEAD at
  // origin's default branch, the current version branch, which moves with every release. The
  // block between the markers is run here as it is in each script, with the user switch stubbed.
  // The check host is Linux, where coreutils' `timeout` runs for real; macOS has none (the macOS
  // script tests run this file too), so there alone it is stood in for by a plain call.
  const tmp = mkdtempSync(path.join(tmpdir(), "mirror-head-"));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const block = (file) => {
    const text = readFileSync(new URL(`../deploy/checks/${file}`, import.meta.url), "utf8");
    const m = text.match(/# >>> mirror HEAD\n([\s\S]*?)# <<< mirror HEAD\n/);
    assert.ok(m, `${file}: no mirror HEAD block`);
    return m[1];
  };
  let n = 0;
  function mirror(originUrl) {
    const dir = path.join(tmp, `m${n++}`);
    const origin = path.join(dir, "origin");
    execFileSync("git", ["init", "-q", "-b", "main", origin]);
    git(origin, "-c", "user.email=ci@example.invalid", "-c", "user.name=ci", "-c", "commit.gpgsign=false",
      "commit", "-q",
      "--allow-empty", "-m", "one");
    git(origin, "branch", "v0.6.0");
    git(origin, "symbolic-ref", "HEAD", "refs/heads/v0.6.0");
    const bare = path.join(dir, "mirror.git");
    execFileSync("git", ["init", "-q", "--bare", bare]);
    git(bare, "remote", "add", "origin", originUrl ?? origin);
    git(bare, "symbolic-ref", "HEAD", "refs/heads/dev");
    return { dir, bare };
  }
  const run = (file, dir) =>
    execFileSync(
      "bash",
      [
        "-c",
        `set -euo pipefail\nas() { shift; "$@"; }\nas_user() { shift; "$@"; }\n` +
          `command -v timeout >/dev/null || timeout() { shift; "$@"; }\n` +
          `BASE=${JSON.stringify(dir)}\nfetch_user=me\n${block(file)}`,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );

  for (const file of ["setup.sh", "polvo-checks"]) {
    test(`${file}: the mirror's HEAD becomes origin's default branch`, () => {
      const { dir, bare } = mirror();
      run(file, dir);
      assert.equal(git(bare, "symbolic-ref", "HEAD"), "refs/heads/v0.6.0");
    });

    test(`${file}: origin unreachable: HEAD is kept, with a warning, and the script goes on`, () => {
      const { dir, bare } = mirror(path.join(tmp, "nowhere"));
      const out = run(file, dir);
      assert.match(out, /warning: origin's default branch is unknown/);
      assert.equal(git(bare, "symbolic-ref", "HEAD"), "refs/heads/dev");
    });
  }
});
