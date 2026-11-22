// The egress log (agent's computer design 10): the proxy's decisions, counted per run, host, port
// and verdict, and written to `run_egress` at the run's end or on the timer. No database: the
// write is a fake that keeps what it was given.
import { afterEach, describe, expect, it } from "vitest";
import type { RunEgressCount } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";

import { createEgressLog } from "../../src/computer/index.js";
import type { EgressLog } from "../../src/computer/index.js";

const SPACE = { id: "space-a", schemaName: "space_a" } as SpaceRef;

describe("the egress log", () => {
  let logs: EgressLog[] = [];
  afterEach(async () => {
    for (const l of logs) await l.stop();
    logs = [];
  });

  function make(o: { fail?: () => boolean; everyMs?: number } = {}) {
    const written: { space: string; counts: RunEgressCount[] }[] = [];
    let t = 0;
    const log = createEgressLog({
      spaceOf: (runId) => (runId.startsWith("run-") ? SPACE : null),
      write: (space, counts) => {
        if (o.fail?.()) return Promise.reject(new Error("database down"));
        written.push({ space: space.id, counts: structuredClone(counts) });
        return Promise.resolve();
      },
      log: createMemoryLogger(),
      now: () => new Date(Date.UTC(2026, 10, 22, 0, 0, t++)),
      ...(o.everyMs ? { everyMs: o.everyMs } : {}),
    });
    logs.push(log);
    return { log, written };
  }

  it("counts each (host, port, verdict) of a run and writes it at the run's end", async () => {
    const { log, written } = make();
    log.record({ runId: "run-1", host: "Registry.NPMJS.org", port: 443, allowed: true });
    log.record({ runId: "run-1", host: "registry.npmjs.org", port: 443, allowed: true });
    log.record({
      runId: "run-1",
      host: "192.168.1.10",
      port: 443,
      allowed: false,
      reason: "private_address",
    });
    expect(written).toEqual([]);
    await log.flushRun("run-1");
    expect(written).toHaveLength(1);
    const rows = written[0]!.counts;
    expect(written[0]!.space).toBe(SPACE.id);
    expect(rows).toHaveLength(2);
    const npm = rows.find((r) => r.host === "registry.npmjs.org")!;
    expect(npm).toMatchObject({ runId: "run-1", port: 443, allowed: true, reason: null, connects: 2 });
    expect(npm.lastAt.getTime()).toBeGreaterThan(npm.firstAt.getTime());
    expect(rows.find((r) => !r.allowed)).toMatchObject({
      host: "192.168.1.10",
      reason: "private_address",
      connects: 1,
    });
    // Written once: nothing left for the next flush.
    await log.flushRun("run-1");
    expect(written).toHaveLength(1);
    expect(log.pending).toBe(0);
  });

  it("ignores a run it does not own, a decision with no run, and a refusal with no reason", async () => {
    const { log, written } = make();
    log.record({ runId: "slot-9", host: "example.com", port: 443, allowed: true });
    log.record({ runId: null, host: "", port: 0, allowed: false, reason: "method" });
    log.record({ runId: "run-2", host: "example.com", port: 443, allowed: false });
    await log.flush();
    expect(written).toEqual([]);
  });

  it("a write that fails keeps its counts for the next one", async () => {
    let down = true;
    const { log, written } = make({ fail: () => down });
    log.record({ runId: "run-3", host: "github.com", port: 443, allowed: true });
    await log.flushRun("run-3");
    expect(written).toEqual([]);
    expect(log.pending).toBe(1);
    log.record({ runId: "run-3", host: "github.com", port: 443, allowed: true });
    down = false;
    await log.flush();
    expect(written[0]!.counts).toEqual([expect.objectContaining({ host: "github.com", connects: 2 })]);
  });

  it("writes on its timer", async () => {
    const { log, written } = make({ everyMs: 10 });
    log.start();
    log.record({ runId: "run-4", host: "api.github.com", port: 443, allowed: true });
    await new Promise((r) => setTimeout(r, 60));
    expect(written).toHaveLength(1);
  });

  it("holds host names only: the counts carry no token, path or address", async () => {
    const { log, written } = make();
    log.record({
      runId: "run-5",
      host: "github.com",
      port: 443,
      allowed: true,
      address: "140.82.121.3",
    });
    await log.flush();
    expect(Object.keys(written[0]!.counts[0]!).sort()).toEqual(
      ["allowed", "connects", "firstAt", "host", "lastAt", "port", "reason", "runId"].sort(),
    );
  });
});
