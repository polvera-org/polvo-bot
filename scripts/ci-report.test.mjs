// node --test scripts/ci-report.test.mjs
// The CI job-summary tables (ci-report.mjs): turbo cache hits and times, the slowest test files.
// Report only, so the cases are about reading what is there and skipping what is not.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { reportFiles, slowestRows, slowestTable, turboRows, turboTable } from "./ci-report.mjs";

test("turbo: every task with its cache status and seconds, slowest first", () => {
  const rows = turboRows([
    {
      tasks: [
        {
          taskId: "@polvo/web#lint",
          cache: { status: "HIT" },
          execution: { startTime: 0, endTime: 300 },
        },
        {
          taskId: "@polvo/db#typecheck",
          cache: { status: "MISS" },
          execution: { startTime: 0, endTime: 4200 },
        },
      ],
    },
    undefined,
    { tasks: [{ taskId: "//#lint:root" }] },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.task, r.cache, r.ms]),
    [
      ["@polvo/db#typecheck", "MISS", 4200],
      ["@polvo/web#lint", "HIT", 300],
      ["//#lint:root", "?", 0],
    ],
  );
  const md = turboTable(rows);
  assert.match(md, /1 of 3 from the cache/);
  assert.match(md, /\| @polvo\/db#typecheck \| MISS \| 4\.2 \|/);
  assert.match(turboTable([]), /No turbo run summary found/);
});

test("slowest: test files across reports, relative to the root, at most n", () => {
  const root = "/r";
  const rows = slowestRows(
    [
      {
        testResults: [
          { name: "/r/packages/engine/test/a.test.ts", startTime: 0, endTime: 48_100 },
          { name: "/r/packages/engine/test/b.test.ts", startTime: 10, endTime: 20 },
        ],
      },
      {
        testResults: [
          { name: "/r/apps/web/test/c.test.tsx", startTime: 0, endTime: 900 },
          { name: "x" },
        ],
      },
      undefined,
    ],
    root,
    2,
  );
  assert.deepEqual(rows, [
    { file: "packages/engine/test/a.test.ts", ms: 48_100 },
    { file: "apps/web/test/c.test.tsx", ms: 900 },
  ]);
  assert.match(slowestTable(rows), /\| 48\.1 \| packages\/engine\/test\/a\.test\.ts \|/);
  assert.match(slowestTable([]), /No vitest report found/);
});

const tmp = mkdtempSync(path.join(tmpdir(), "ci-report-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

test("reports are found in apps/*, packages/* and packages/plugins/*, not in node_modules", () => {
  for (const dir of [
    "apps/web",
    "packages/db",
    "packages/plugins/github",
    "packages/db/node_modules/x",
  ]) {
    mkdirSync(path.join(tmp, dir, ".vitest"), { recursive: true });
    writeFileSync(path.join(tmp, dir, ".vitest", "report.json"), "{}");
  }
  assert.deepEqual(
    reportFiles(tmp).map((f) => path.relative(tmp, f)),
    [
      "apps/web/.vitest/report.json",
      "packages/db/.vitest/report.json",
      "packages/plugins/github/.vitest/report.json",
    ],
  );
});
