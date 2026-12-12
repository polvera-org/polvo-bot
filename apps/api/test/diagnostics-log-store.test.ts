import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecretRedactor } from "@polvo/engine";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createLogStore } from "../src/diagnostics/log-store.js";
import { createApiLogger } from "../src/logger.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "polvo-logs-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const secret = "diagnostics-test-secret-value";
const readOptions = () => ({
  spaceId: "mine",
  spaceSlug: "my-space",
  redactor: createSecretRedactor({ secrets: [secret] }),
});
const logFile = (backup = false) =>
  join(dir, "ops", backup ? "server.log.1.jsonl" : "server.log.jsonl");

it("rotates within its byte budget and reads both files after restart", () => {
  const store = createLogStore(dir, { maxBytes: 100 });
  for (let time = 1; time <= 5; time++) {
    store.stream.write(JSON.stringify({ time, level: 30, msg: "é".repeat(10) }) + "\n");
  }
  store.flush();
  store.close();
  const reopened = createLogStore(dir, { maxBytes: 100 });
  expect(reopened.query(readOptions())).toMatchObject({
    entries: [{ time: 4 }, { time: 5 }],
    totalMatched: 2,
    truncated: false,
    oldestAvailable: 4,
  });
  for (const file of [logFile(), logFile(true)]) {
    expect(statSync(file).size).toBeLessThanOrEqual(100);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  }
  expect(statSync(join(dir, "ops")).mode & 0o777).toBe(0o700);
  reopened.close();
});

it("filters and limits visible results in file order", () => {
  const store = createLogStore(dir);
  const base = { level: 40, msg: "needLE", area: "runs" };
  for (const row of [
    { time: 1 },
    { time: 2, level: 20 },
    { time: 3, area: "boot" },
    { time: 4, msg: "other" },
    { time: 5 },
    { time: 6 },
    { time: 7, spaceId: "other" },
    { time: 8 },
  ])
    store.stream.write(JSON.stringify({ ...base, ...row }) + "\n");
  expect(
    store.query({
      ...readOptions(),
      since: 2,
      until: 7,
      minLevel: "warn",
      area: "runs",
      query: "needle",
      limit: 1,
    }),
  ).toMatchObject({ entries: [{ time: 6 }], totalMatched: 2, truncated: true, oldestAvailable: 1 });
  store.close();
});

it("caps both the requested count and serialized result size", () => {
  const store = createLogStore(dir);
  for (let time = 0; time < 210; time++) {
    store.stream.write(JSON.stringify({ time, level: 30, msg: "small" }) + "\n");
  }
  expect(store.query(readOptions()).entries).toHaveLength(50);
  const limited = store.query({ ...readOptions(), limit: 1000 });
  expect(limited.entries).toHaveLength(200);
  expect(limited.entries[0]?.time).toBe(10);
  for (let time = 210; time < 410; time++) {
    store.stream.write(JSON.stringify({ time, level: 30, msg: "é".repeat(1500) }) + "\n");
  }
  const bounded = store.query({ ...readOptions(), limit: 200 });
  expect(bounded).toMatchObject({ totalMatched: 410, truncated: true });
  expect(bounded.entries.at(-1)?.time).toBe(409);
  expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThan(64 * 1024);
  store.close();
});

it("enforces the space wall before returning or counting entries", () => {
  const store = createLogStore(dir);
  const rows = [
    {},
    { spaceId: "mine", runId: "a" },
    { space: "my-space" },
    { req: { url: "/api?space=mine" } },
    { req: { url: "/api/health" } },
    { req: { url: "/api/runs/local?space=mine" } },
    { req: { url: "/api/instance/update" } },
    { req: { url: "/api/spaces" } },
    { req: { url: "/api/runs/foreign" } },
    { req: { url: "/api/chats/foreign" } },
    { req: { url: "/api/spaces/foreign" } },
    { req: { url: "/api/instance-extra/foreign" } },
    { spaceId: 5 },
    { spaceId: ["other"] },
    { spaceId: "" },
    { spaceId: null, req: { url: "/api/health" } },
    { space: { id: "other" } },
    { spaceId: "other", space: "my-space" },
    { space: "other" },
    { req: { url: "/api?x=1&sp%61ce=other" } },
    { req: { url: "/api?space=mine&space=other" } },
    ...[
      "runId",
      "sessionId",
      "threadId",
      "agentId",
      "automationId",
      "automationRunId",
      "workspaceId",
      "approvalId",
      "callId",
      "childId",
      "proposalId",
      "credentialId",
    ].map((key) => ({ [key]: "a" })),
    { nested: { runId: "a" } },
  ];
  rows.forEach((row, time) =>
    store.stream.write(JSON.stringify({ time, level: 30, ...row }) + "\n"),
  );
  const result = store.query(readOptions());
  expect(result.entries.map(({ time }) => time)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(result.totalMatched).toBe(8);
  store.close();
});

it("keeps logging to stdout through a failed rotation and resumes storing lines", () => {
  const store = createLogStore(dir, { maxBytes: 200 });
  try {
    const stdout: string[] = [];
    const logger = createApiLogger(
      { level: "info", redactor: readOptions().redactor, logStore: store },
      {
        write(line) {
          stdout.push(line);
        },
      },
    );
    logger.info("before " + "x".repeat(60));
    mkdirSync(logFile(true));
    expect(() => logger.info("during " + "x".repeat(60))).not.toThrow();
    expect(stdout.join("")).toContain("during ");
    expect(readFileSync(logFile(), "utf8")).not.toContain("during ");
    rmSync(logFile(true), { recursive: true });
    logger.info("after " + "x".repeat(60));
    expect(store.query(readOptions()).entries.map(({ msg }) => String(msg).split(" ")[0])).toEqual([
      "before",
      "after",
    ]);
    store.close();
    logger.info("closed");
    expect(readFileSync(logFile(), "utf8")).not.toContain("closed");
  } finally {
    store.close();
  }
});

it("tees redacted debug logs and redacts complete strings before clipping on read", () => {
  const store = createLogStore(dir);
  const stdout: string[] = [];
  const { redactor } = readOptions();
  const logger = createApiLogger(
    { level: "debug", redactor, logStore: store },
    {
      write: (line) => {
        stdout.push(line);
      },
    },
  );
  logger.debug({ details: secret }, "debug line");
  expect(stdout.join("")).toContain("debug line");
  expect(readFileSync(logFile(), "utf8")).toContain("debug line");
  expect(stdout.join("")).not.toContain(secret);
  expect(readFileSync(logFile(), "utf8")).not.toContain(secret);
  appendFileSync(
    logFile(),
    JSON.stringify({ time: 2, level: 30, data: { text: "x".repeat(995) + secret } }) + "\n",
  );
  const planted = store.query(readOptions()).entries.at(-1);
  expect(planted).toMatchObject({ data: { text: "x".repeat(995) + "[reda" } });
  store.close();
});
