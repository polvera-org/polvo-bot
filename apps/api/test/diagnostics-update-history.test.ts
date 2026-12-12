import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateStatusSchema } from "@polvo/shared";
import { afterEach, beforeEach, expect, it } from "vitest";
import { compose } from "../src/compose.js";
import { loadConfig } from "../src/config.js";
import { stackEnv, throwawayDb } from "./e2e/support/stack.js";
import { dbReachable } from "./support/world.js";
import { createUpdateHistory } from "../src/diagnostics/update-history.js";
import { readStatus } from "../src/updates.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "polvo-updates-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = "2026-12-11T01:00:00Z";
const done = updateStatusSchema.parse({
  schema: 1,
  id: "update-1",
  kind: "release",
  state: "succeeded",
  step: "done",
  from: "0.5.0",
  to: "0.5.1",
  startedAt: at,
  updatedAt: at,
  finishedAt: at,
});

it("records boots and deduplicates terminal helper status across restarts", () => {
  const first = createUpdateHistory(dir);
  first.recordBoot({ version: "0.5.1", build: null, at });
  first.recordStatus({ ...done, state: "running" });
  writeFileSync(join(dir, "status.json"), JSON.stringify(done));
  const status = readStatus(dir, () => {
    throw new Error("unexpected malformed status");
  });
  first.recordStatus(status);
  first.recordStatus(status);
  const second = createUpdateHistory(dir);
  second.recordBoot({ version: "0.5.1", build: null, at });
  second.recordStatus(status);
  second.recordStatus({ ...done, state: "rolled_back" });
  expect(second.read()).toMatchObject([
    { kind: "boot", version: "0.5.1", build: null, at },
    { kind: "update", id: "update-1", updateKind: "release", state: "succeeded", finishedAt: at },
    { kind: "boot" },
    { kind: "update", state: "rolled_back" },
  ]);
});

it.skipIf(!(await dbReachable()))(
  "records the running build and helper job at API boot",
  async () => {
    writeFileSync(join(dir, "status.json"), JSON.stringify(done));
    const db = await throwawayDb();
    try {
      const env = stackEnv({ dbUrl: db.url, dataDir: dir, pagesPort: 0 });
      const composed = await compose(loadConfig(env), {
        env,
        version: "0.5.1-pre.42.g0a1b2c3d4e5f",
        updates: { statusDir: dir },
      });
      try {
        expect(composed.deps.updateHistory?.read()).toMatchObject([
          { kind: "boot", version: "0.5.1-pre.42.g0a1b2c3d4e5f", build: "0a1b2c3d4e5f" },
          { kind: "update", id: done.id, state: "succeeded", finishedAt: at },
        ]);
      } finally {
        await composed.stop();
      }
    } finally {
      await db.drop();
    }
  },
);

it("keeps the last 100 entries on disk", () => {
  const history = createUpdateHistory(dir);
  for (let i = 0; i < 105; i++) history.recordStatus({ ...done, id: String(i) });
  const file = join(dir, "ops", "update-history.jsonl");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, "utf8").trimEnd().split("\n")).toHaveLength(100);
  const entries = createUpdateHistory(dir).read();
  expect(entries.at(0)).toMatchObject({ id: "5" });
  expect(entries.at(-1)).toMatchObject({ id: "104" });
});
