// Run slots and the two queues (design 8): numbered slots, the slot variables, the kept slot,
// queue positions, and a delegated helper that runs in its caller's slot. Also the browser a run
// leaves open (#373), closed by `finalize` before the slot is free, and left alone at the end of a
// helper that shares its caller's: with a stand-in `agent-browser` first on the harness PATH.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunEvent, RunRequest } from "@polvo/kernel";
import { browserSocketDir } from "@polvo/kernel/harness";
import { assertRunLog, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { z } from "zod";

import { PORT_BASE, createSlots, portBaseOf } from "../../src/index.js";
import type { EnvProviderContext, SlotInfo } from "../../src/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

describe("createSlots", () => {
  it("gives the lowest free slot and reuses a freed one", () => {
    const s = createSlots(3);
    expect([s.take("first"), s.take("first"), s.take("first")]).toEqual([0, 1, 2]);
    expect(s.take("first")).toBeNull();
    expect(s.running()).toBe(3);
    s.free(1);
    expect(s.running()).toBe(2);
    expect(s.take("first")).toBe(1);
    s.free(7); // not held: nothing happens
    expect(s.running()).toBe(3);
  });

  it("keeps one slot from background runs when max >= 2", () => {
    const s = createSlots(3);
    expect(s.take("background")).toBe(0);
    expect(s.take("background")).toBe(1);
    expect(s.take("background")).toBeNull();
    expect(s.take("first")).toBe(2);
    s.free(0);
    expect(s.take("background")).toBe(0);
    s.free(2);
    // Two background runs hold slots: the free one stays for the first class.
    expect(s.take("background")).toBeNull();
    expect(s.take("first")).toBe(2);
  });

  it("lets one background run start when max is 1", () => {
    const s = createSlots(1);
    expect(s.take("background")).toBe(0);
    expect(s.take("first")).toBeNull();
    s.free(0);
    expect(s.take("first")).toBe(0);
    expect(s.take("background")).toBeNull();
  });

  it("numbers the ports of a slot", () => {
    expect(PORT_BASE).toBe(20_000);
    expect(portBaseOf(0)).toBe(20_000);
    expect(portBaseOf(3)).toBe(20_300);
  });
});

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const UID = process.getuid!();
const browserRoot = mkdtempSync(path.join(tmpdir(), "slots-browser-"));
const browserBin = path.join(browserRoot, "bin");
const browserCalls = path.join(browserRoot, "calls.log");
mkdirSync(browserBin);
/**
 * The stand-in `agent-browser`, as in browser-end.test.ts. Its socket dir is the shim's: the given
 * one, else `/tmp/ab-<uid>-$POLVO_RUN_ID`. `open` starts a daemon (argv0 `agent-browser-daemon`)
 * detached in a session of its own and returns once its pid file is written; `close` stops it and
 * removes the pid file. Every call is logged with its socket dir.
 */
writeFileSync(
  path.join(browserBin, "agent-browser"),
  `#!/bin/bash
d=\${AGENT_BROWSER_SOCKET_DIR:-/tmp/ab-$(id -u)-$POLVO_RUN_ID}
printf '%s|%s\\n' "$*" "$d" >>'${browserCalls}'
case $1 in
  open)
    mkdir -p -m 0700 "$d"
    setsid bash -c 'echo $$ >"$1/default.pid.tmp"; mv "$1/default.pid.tmp" "$1/default.pid"; exec -a agent-browser-daemon sleep 300' _ "$d" </dev/null >/dev/null 2>&1 &
    for _ in $(seq 100); do [ -f "$d/default.pid" ] && exit 0; sleep 0.05; done
    exit 1 ;;
  close)
    p=$(cat "$d/default.pid") && kill -KILL "$p"
    rm -f "$d/default.pid"
    exit 0 ;;
esac
`,
);
chmodSync(path.join(browserBin, "agent-browser"), 0o755);

/** The daemons the stand-in started, by the run whose agent opened the browser. */
const browsers = new Map<string, number>();
/** The caller's browser right after its helper ended, by the caller's run. */
const afterHelper = new Map<string, { dir: boolean; daemon: boolean }>();

afterAll(() => {
  for (const [runId, pid] of browsers) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // gone already
    }
    rmSync(browserSocketDir(UID, runId), { recursive: true, force: true });
  }
  rmSync(browserRoot, { recursive: true, force: true });
});

/** Running, not a zombie. */
function alive(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z";
  } catch {
    return false;
  }
}

async function goneSoon(pid: number): Promise<boolean> {
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
}

const browserCallLines = () =>
  existsSync(browserCalls) ? readFileSync(browserCalls, "utf8").trim().split("\n") : [];

/** `agent-browser open` by name, in the run's environment, as the run's agent would. */
function openBrowser(req: RunRequest): void {
  const r = spawnSync("agent-browser", ["open", "http://x"], {
    env: { ...req.env },
    stdio: "ignore",
  });
  if (r.status !== 0) throw new Error(`agent-browser open: ${r.status ?? String(r.error)}`);
  const pidFile = path.join(browserSocketDir(UID, req.runId), "default.pid");
  browsers.set(req.runId, Number(readFileSync(pidFile, "utf8")));
}

/** Calls the test host tool that starts a helper run in the caller's folder, asking it for "help". */
const handTo = (agentId: string) =>
  fakeScripts.appTool("test_hand_off", { agentId, task: "help" });

/** The prompt picks the script, so concurrent runs do not depend on the order they start in. */
function harness(): FakeHarness {
  return createFakeHarness({
    defaultScript: (req) => {
      if (req.prompt.startsWith("hang")) return fakeScripts.hang();
      if (req.prompt.startsWith("crash")) return fakeScripts.crash();
      // Opens the browser, never closes it, and hands "help" to a helper.
      if (req.prompt.startsWith("browser-delegate:")) {
        openBrowser(req);
        return handTo(req.prompt.slice("browser-delegate:".length));
      }
      if (req.prompt.startsWith("delegate:"))
        return handTo(req.prompt.slice("delegate:".length));
      return fakeScripts.reply("done");
    },
  });
}

async function send(t: TestEngine, agentId: string, text: string) {
  const ref = await t.engine.threads.open(t.space, agentId);
  const sent = await t.engine.threads.send(t.space, ref.threadId, {
    text,
    origin: owner(t.ownerId),
  });
  if (sent.kind !== "started") throw new Error("expected the run to start");
  return sent.runId;
}

const queueEvents = (events: RunEvent[]) =>
  events.flatMap((e) => (e.type === "run.queue" ? [e.ahead] : []));

const reqOf = (fake: FakeHarness, runId: string) => fake.runs.find((r) => r.runId === runId);

describe.skipIf(!reachable)("run slots in the runner", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  const provided: EnvProviderContext[] = [];
  const slotted: SlotInfo[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    fake = harness();
    t = await startEngine({ space: await db.space(), harnesses: [fake], config: { maxRuns: 2 } });
    t.engine.runs.addEnvProvider((ctx) => {
      provided.push(ctx);
      return { TEST_SLOT_DB: `db-${ctx.slot}` };
    });
    // A provider that throws is logged; the run starts without its variables.
    t.engine.runs.addEnvProvider(() => {
      throw new Error("provider down");
    });
    t.engine.runs.onSlot((info) => slotted.push(info));
    // Agents named "Bg ..." are children: background class.
    t.engine.extend({
      name: "test-classes",
      planRun: (_space, { agent }) =>
        agent.name.startsWith("Bg") ? { queueClass: "background" } : null,
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("gives each running run its own slot, the slot variables, and frees it at the end", async () => {
    const [a, b, c] = await Promise.all([t.agent(), t.agent(), t.agent()]);
    const r1 = await send(t, a.id, "hang 1");
    const r2 = await send(t, b.id, "hang 2");
    const r3 = await send(t, c.id, "hang 3");
    await until(() => reqOf(fake, r1) && reqOf(fake, r2), "two runs to start");
    expect(t.engine.runs.capacity()).toEqual({ max: 2, running: 2, queued: 1 });

    const env1 = reqOf(fake, r1)!.env;
    const env2 = reqOf(fake, r2)!.env;
    expect(new Set([env1.POLVO_RUN_SLOT, env2.POLVO_RUN_SLOT])).toEqual(new Set(["0", "1"]));
    for (const env of [env1, env2]) {
      const slot = Number(env.POLVO_RUN_SLOT);
      expect(env.POLVO_PORT_BASE).toBe(String(portBaseOf(slot)));
      expect(env.TEST_SLOT_DB).toBe(`db-${slot}`);
    }
    expect(t.engine.runs.envOf(r1)).toEqual(env1);
    expect(t.engine.runs.envOf(r3)).toBeNull();
    expect(provided.find((p) => p.runId === r1)).toMatchObject({ slot: Number(env1.POLVO_RUN_SLOT) });
    expect(slotted.filter((s) => [r1, r2].includes(s.runId))).toHaveLength(2);
    expect(slotted.some((s) => s.runId === r3)).toBe(false);

    // The third waits, next in line, and knows it.
    expect(t.engine.runs.queueAhead(r3)).toBe(0);
    expect(t.engine.runs.queueAhead(r1)).toBeNull();
    await until(async () => queueEvents(await t.events(r3)).length > 0, "r3's queue event");

    // The lease of the default copy.
    expect(typeof t.engine.runs.leaseOf(r1)).toBe("function");
    expect(t.engine.runs.leaseOf(r3)).toBeNull();

    const freed = env1.POLVO_RUN_SLOT;
    await t.engine.runs.stop(t.space, r1, { userId: t.ownerId });
    await until(() => reqOf(fake, r3), "the third run to start");
    expect(reqOf(fake, r3)!.env.POLVO_RUN_SLOT).toBe(freed);
    expect(slotted.find((s) => s.runId === r3)).toMatchObject({ slot: Number(freed) });
    expect(t.engine.runs.envOf(r1)).toBeNull();
    expect(t.engine.runs.leaseOf(r1)).toBeNull();

    await t.engine.runs.stop(t.space, r2, { userId: t.ownerId });
    await t.engine.runs.stop(t.space, r3, { userId: t.ownerId });
    await t.engine.idle();
    expect(t.engine.runs.capacity()).toEqual({ max: 2, running: 0, queued: 0 });
    // A run that started at once was never told a position.
    expect(queueEvents(await t.events(r1))).toEqual([]);
    expect(queueEvents(await t.events(r3))).toEqual([0]);
    for (const id of [r1, r2, r3]) assertRunLog(await t.events(id));
  });

  it("frees the slot of a run that fails, and of a queued run that is stopped", async () => {
    const [a, b, c, d] = await Promise.all([t.agent(), t.agent(), t.agent(), t.agent()]);
    const r1 = await send(t, a.id, "hang");
    const r2 = await send(t, b.id, "hang");
    const r3 = await send(t, c.id, "hang");
    const r4 = await send(t, d.id, "hang");
    await until(() => reqOf(fake, r1) && reqOf(fake, r2), "two runs to start");
    expect(t.engine.runs.queueAhead(r3)).toBe(0);
    expect(t.engine.runs.queueAhead(r4)).toBe(1);

    // Stopping a queued run moves the one behind it up.
    await t.engine.runs.stop(t.space, r3, { userId: t.ownerId });
    // Not `t.done`: that waits for the whole engine to be idle, and two runs still hang.
    const stopped = await t.engine.runs.wait(t.space, r3, { timeoutMs: 10_000 });
    expect(stopped?.state).toBe("cancelled");
    expect(t.engine.runs.queueAhead(r4)).toBe(0);
    await until(async () => queueEvents(await t.events(r4)).join() === "1,0", "r4 to move up");
    expect(t.engine.runs.capacity()).toMatchObject({ running: 2, queued: 1 });
    expect(reqOf(fake, r3)).toBeUndefined();

    await t.engine.runs.stop(t.space, r1, { userId: t.ownerId });
    await until(() => reqOf(fake, r4), "r4 to start");
    await t.engine.runs.stop(t.space, r2, { userId: t.ownerId });
    await t.engine.runs.stop(t.space, r4, { userId: t.ownerId });
    await t.engine.idle();

    // A crash ends the run as failed and gives the slot back.
    const e = await t.agent();
    const crashed = await send(t, e.id, "crash");
    expect((await t.done(crashed)).state).toBe("failed");
    expect(t.engine.runs.capacity()).toEqual({ max: 2, running: 0, queued: 0 });
    const f = await t.agent();
    const next = await send(t, f.id, "reply");
    expect((await t.done(next)).state).toBe("succeeded");
    expect(reqOf(fake, next)!.env.POLVO_RUN_SLOT).toBe("0");
    for (const id of [r3, r4, crashed]) assertRunLog(await t.events(id));
  });

  it("lets a first-class run pass queued background runs, and keeps a slot from background", async () => {
    const [bg1, bg2] = await Promise.all([t.agent({ name: "Bg one" }), t.agent({ name: "Bg two" })]);
    const [f1, f2] = await Promise.all([t.agent(), t.agent()]);
    const b1 = await send(t, bg1.id, "hang");
    await until(() => reqOf(fake, b1), "the first background run to start");
    // A slot is free, but it is the kept one: the second background run waits.
    const b2 = await send(t, bg2.id, "hang");
    expect(t.engine.runs.capacity()).toEqual({ max: 2, running: 1, queued: 1 });
    expect(t.engine.runs.queueAhead(b2)).toBe(0);

    // The owner's message takes the kept slot at once.
    const o1 = await send(t, f1.id, "hang");
    await until(() => reqOf(fake, o1), "the owner's run to start");
    expect(t.engine.runs.queueAhead(o1)).toBeNull();

    // Another owner's message goes ahead of the waiting background run.
    const o2 = await send(t, f2.id, "hang");
    expect(t.engine.runs.queueAhead(o2)).toBe(0);
    expect(t.engine.runs.queueAhead(b2)).toBe(1);
    await until(async () => queueEvents(await t.events(b2)).join() === "0,1", "b2 to move back");

    // A freed slot goes to the first class.
    await t.engine.runs.stop(t.space, o1, { userId: t.ownerId });
    await until(() => reqOf(fake, o2), "o2 to start");
    expect(reqOf(fake, b2)).toBeUndefined();
    await until(async () => queueEvents(await t.events(b2)).join() === "0,1,0", "b2 to move up");

    // The background run starts when the background run before it ends.
    await t.engine.runs.stop(t.space, b1, { userId: t.ownerId });
    await until(() => reqOf(fake, b2), "b2 to start");
    expect(queueEvents(await t.events(o2))).toEqual([0]);
    for (const id of [b2, o2]) await t.engine.runs.stop(t.space, id, { userId: t.ownerId });
    await t.engine.idle();
    for (const id of [b1, b2, o1, o2]) assertRunLog(await t.events(id));
  });
});

describe.skipIf(!reachable)("one slot", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  const provided: string[] = [];
  const helpers: string[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    fake = harness();
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      // The stand-in agent-browser first on the run's PATH, as the image's shim is.
      config: { maxRuns: 1, harnessPath: `${browserBin}:/usr/bin:/bin` },
    });
    t.engine.runs.addEnvProvider((ctx) => {
      provided.push(ctx.runId);
      return { TEST_SLOT_DB: `db-${ctx.slot}-${ctx.runId}` };
    });
    t.engine.extend({
      name: "test-hand-off",
      planRun: (_space, { agent }) =>
        agent.name.startsWith("Bg") ? { queueClass: "background" } : null,
      hostTools: [
        {
          name: "test_hand_off",
          description: "Hands a task to another agent, in the caller's folder.",
          input: z.object({ agentId: z.string(), task: z.string() }),
          async call(raw, { scope }) {
            const input = raw as { agentId: string; task: string };
            const started = await t.engine.runs.start(
              scope.space,
              {
                agentId: input.agentId,
                prompt: input.task,
                origin: { kind: "delegation", parentRunId: scope.runId },
              },
              { parent: scope, shareParentWorkdir: true },
            );
            helpers.push(started.runId);
            // While the helper runs: it takes no slot of its own and holds no lease.
            const capacity = t.engine.runs.capacity();
            const lease = t.engine.runs.leaseOf(started.runId);
            const outcome = await t.engine.runs.wait(scope.space, started.runId, {
              timeoutMs: 10_000,
            });
            // The helper has ended (its `finalize` is done): the caller's browser, if it opened one.
            const daemon = browsers.get(scope.runId);
            if (daemon !== undefined)
              afterHelper.set(scope.runId, {
                dir: existsSync(browserSocketDir(UID, scope.runId)),
                daemon: alive(daemon),
              });
            return { ok: true, output: { state: outcome?.state, capacity, lease: lease === null } };
          },
        },
      ],
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("still starts a background run", async () => {
    const bg = await t.agent({ name: "Bg solo" });
    const run = await send(t, bg.id, "reply");
    expect((await t.done(run)).state).toBe("succeeded");
    expect(reqOf(fake, run)!.env.POLVO_RUN_SLOT).toBe("0");
  });

  it("starts a delegated helper at once in its caller's slot, without calling a provider", async () => {
    const lead = await t.agent({ name: "Lead" });
    const helper = await t.agent({ name: "Helper" });
    const parent = await send(t, lead.id, `delegate:${helper.id}`);
    expect((await t.done(parent)).state).toBe("succeeded");
    expect(helpers).toHaveLength(1);
    const child = helpers[0]!;
    expect(fake.toolResults.at(-1)).toMatchObject({
      ok: true,
      payload: { state: "succeeded", capacity: { max: 1, running: 1, queued: 0 }, lease: true },
    });
    const penv = reqOf(fake, parent)!.env;
    const cenv = reqOf(fake, child)!.env;
    expect(cenv.POLVO_RUN_SLOT).toBe("0");
    expect(cenv.POLVO_PORT_BASE).toBe(penv.POLVO_PORT_BASE);
    // The caller's test database, not one of its own.
    expect(cenv.TEST_SLOT_DB).toBe(`db-0-${parent}`);
    expect(provided).toContain(parent);
    expect(provided).not.toContain(child);
    expect(queueEvents(await t.events(child))).toEqual([]);
    assertRunLog(await t.events(child));
    expect(t.engine.runs.capacity()).toEqual({ max: 1, running: 0, queued: 0 });
  });

  it("closes the browser a run leaves open at its end, and not at its helper's end (#373)", async () => {
    const lead = await t.agent({ name: "Lead browser" });
    const helper = await t.agent({ name: "Helper browser" });
    const before = helpers.length;
    const parent = await send(t, lead.id, `browser-delegate:${helper.id}`);
    expect((await t.done(parent)).state).toBe("succeeded");
    expect(helpers).toHaveLength(before + 1);
    const child = helpers.at(-1)!;
    const dir = browserSocketDir(UID, parent);

    // The run's own POLVO_RUN_ID, and its helper gets its caller's: one socket dir for both.
    const penv = reqOf(fake, parent)!.env;
    expect(penv.POLVO_RUN_ID).toBe(parent);
    expect(penv.PATH!.split(":")[0]).toBe(browserBin);
    expect(reqOf(fake, child)!.env.POLVO_RUN_ID).toBe(parent);

    // The helper's end left its caller's browser running and its dir in place.
    const daemon = browsers.get(parent)!;
    expect(daemon).toBeGreaterThan(1);
    expect(afterHelper.get(parent)).toEqual({ dir: true, daemon: true });

    // The caller's end closed it, in the run's dir, and removed the dir.
    expect(await goneSoon(daemon)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    const calls = browserCallLines().filter((l) => l.endsWith(`|${dir}`));
    expect(calls).toEqual([`open http://x|${dir}`, `close --all|${dir}`]);
    assertRunLog(await t.events(parent));
    assertRunLog(await t.events(child));
  });

  it("starts no close for a run that never opened the browser (#373)", async () => {
    const agent = await t.agent({ name: "No browser" });
    const run = await send(t, agent.id, "reply");
    expect((await t.done(run)).state).toBe("succeeded");
    expect(reqOf(fake, run)!.env.POLVO_RUN_ID).toBe(run);
    expect(existsSync(browserSocketDir(UID, run))).toBe(false);
    expect(browserCallLines().some((l) => l.endsWith(`|${browserSocketDir(UID, run)}`))).toBe(
      false,
    );
  });
});
