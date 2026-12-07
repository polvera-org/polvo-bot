// The plugin against the real `crabagent` binary, a real Sandcrab backend and a real model:
// prompt, permission request, tool in the sandbox, result; a resume of that conversation; a
// refused request; a cancel in the middle of a command. Skipped unless CRABAGENT_LIVE_BIN is set:
//
//   CRABAGENT_LIVE_BIN            the binary (absolute)
//   CRABAGENT_LIVE_BASE_URL       an OpenAI-compatible endpoint, ending in /v1
//   CRABAGENT_LIVE_MODEL          a model id of that endpoint
//   CRABAGENT_LIVE_BACKEND        docker (default) or libkrun
//   CRABAGENT_LIVE_TEMPLATE       default ts-dev; its image built and pinned on this host
//   CRABAGENT_LIVE_TEMPLATES_DIR  the folder that holds the template's folder
//   CRABAGENT_LIVE_SANDCRAB_HOME  Sandcrab's state folder (the pins)
//   CRABAGENT_LIVE_CRABD          the static crabd (optional)
//   CRABAGENT_LIVE_API_KEY        the endpoint's key (default: a placeholder, for a proxy that adds it)
//
// It spends a few model requests and starts real sandboxes. Lines starting `live:` on stdout are
// the timings it measured.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { createAcpHarness } from "@polvo/acp";
import type { Harness, HarnessEvent, HarnessExit, RunHandle, RunRequest } from "@polvo/kernel";
import { createMemoryLogger, removeRunDirs, tempRunRequest, testSpace } from "@polvo/kernel/testing";

import { profileOptions } from "../../src/plugin.js";
import { CRABAGENT_BIN, CRABAGENT_SETTLE_MS, crabagentProfile } from "../../src/profile.js";
import { permissions, type Asked } from "../support.js";

const env = process.env;
const BIN = env.CRABAGENT_LIVE_BIN ?? "";
const MODEL = env.CRABAGENT_LIVE_MODEL ?? "";
/** A real sandbox start and a few model requests per test. */
const TIMEOUT_MS = 240_000;
const live = BIN !== "" && MODEL !== "" && (env.CRABAGENT_LIVE_BASE_URL ?? "") !== "";

const made: RunRequest[] = [];
const temps: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const note = (what: string, value: unknown) => console.info(`live: ${what} ${JSON.stringify(value)}`);

/** The profile exactly as the plugin builds it from its settings. */
const profile = () =>
  crabagentProfile(
    profileOptions({
      provider: "openai-compatible",
      baseUrl: env.CRABAGENT_LIVE_BASE_URL,
      models: MODEL,
      backend: env.CRABAGENT_LIVE_BACKEND ?? "docker",
      template: env.CRABAGENT_LIVE_TEMPLATE ?? "ts-dev",
      templatesDir: env.CRABAGENT_LIVE_TEMPLATES_DIR,
      sandcrabHome: env.CRABAGENT_LIVE_SANDCRAB_HOME,
      crabdPath: env.CRABAGENT_LIVE_CRABD,
    }),
  );

function harness(asked: Asked, settleMs = CRABAGENT_SETTLE_MS): Harness {
  const key = env.CRABAGENT_LIVE_API_KEY ?? "placeholder-key-the-proxy-replaces";
  return createAcpHarness(profile(), {
    bins: { [CRABAGENT_BIN]: BIN },
    auth: (fn) => fn({ kind: "secret", value: key }),
    approvals: "ask",
    permissions: asked,
    space: testSpace(),
    log: createMemoryLogger(),
    settleMs,
  });
}

function request(over: Partial<RunRequest>): RunRequest {
  const req = tempRunRequest({ model: MODEL, instructions: "You are a test agent. Do exactly what is asked, with the fewest steps.", ...over });
  made.push(req);
  return req;
}

interface Ran {
  events: HarnessEvent[];
  exit: HarnessExit;
  ms: number;
  /** From the result to the process's end: how long it took to leave (its sandbox destroyed). */
  leaveMs: number | null;
}

async function collect(handle: RunHandle, onEvent?: (ev: HarnessEvent) => void): Promise<Ran> {
  const t0 = Date.now();
  const events: HarnessEvent[] = [];
  let resultAt: number | null = null;
  for await (const ev of handle.events) {
    events.push(ev);
    if (ev.kind === "result") resultAt = Date.now();
    onEvent?.(ev);
  }
  const exit = await handle.exit;
  return { events, exit, ms: Date.now() - t0, leaveMs: resultAt === null ? null : Date.now() - resultAt };
}

const kinds = (events: HarnessEvent[]) => events.map((e) => (e.kind === "tool" ? `tool:${e.phase}` : e.kind));
const result = (r: Ran) => r.events.find((e) => e.kind === "result");
const explain = (r: Ran) => JSON.stringify({ kinds: kinds(r.events), errors: r.events.filter((e) => e.kind === "error"), exit: r.exit });

/** The containers running on this host (Docker backend), by id. Others may start their own beside this test. */
function containers(): string[] {
  try {
    return execFileSync("docker", ["ps", "-q"], { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    // ignore: no docker client on this PATH, so nothing to count
    return [];
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!live)("crabagent, the real binary", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "polvo-crabagent-live-state-"));
  temps.push(stateDir);
  let conversation = "";
  let workdir = "";

  it("a prompt: the command is asked, runs in the sandbox on the mounted folder, and the turn ends", async () => {
    const before = containers();
    const asked = permissions(true);
    const req = request({ stateDir, prompt: "Use the bash tool to run exactly this command: echo crab-ok > proof.txt\nThen answer with the single word: done" });
    workdir = req.workdir;
    const r = await collect(await harness(asked).start(req));
    note("start", { ms: r.ms, leaveMs: r.leaveMs, kinds: kinds(r.events), exit: r.exit.code, signal: r.exit.signal });
    expect(result(r), explain(r)).toMatchObject({ kind: "result", ok: true, stopReason: "end_turn" });
    // The request reached polvo's bridge under the tool's own name, with the command.
    expect(asked.asked.length).toBeGreaterThanOrEqual(1);
    expect(asked.asked[0]).toMatchObject({ toolName: "bash" });
    expect(JSON.stringify(asked.asked[0]!.input)).toContain("proof.txt");
    const start = r.events.find((e) => e.kind === "tool" && e.phase === "start");
    expect(start).toMatchObject({ name: "bash", stepKind: "terminal", origin: "harness" });
    expect(r.events.find((e) => e.kind === "tool" && e.phase === "end")).toMatchObject({ ok: true });
    // The sandbox wrote through the mount, at the same path.
    expect(readFileSync(join(req.workdir, "proof.txt"), "utf8").trim()).toBe("crab-ok");
    expect(r.events.some((e) => e.kind === "usage")).toBe(true);
    expect(r.events.some((e) => e.kind === "context")).toBe(true);
    const conv = r.events.find((e) => e.kind === "conversation");
    expect(conv).toBeDefined();
    conversation = conv?.kind === "conversation" ? conv.id : "";
    // The journal is in the space's state folder, where the next run finds it.
    expect(existsSync(join(stateDir, "crabagent", "sessions"))).toBe(true);
    // It left by itself, inside the settle time, with its sandbox gone.
    expect(r.exit.signal, explain(r)).toBeNull();
    expect(r.exit.code).toBe(0);
    await sleep(500);
    note("start: containers left", containers().filter((c) => !before.includes(c)).length);
  }, TIMEOUT_MS);

  it("a resume: the same conversation in a new process and a new sandbox", async () => {
    expect(conversation).not.toBe("");
    const asked = permissions(true);
    const req = request({ stateDir, workdir, conversationId: conversation, prompt: "Which file did you write in your last command? Answer with the file name only, and use no tool." });
    // No tool call, so the turn can end while the sandbox is still starting: a long settle time
    // here measures how long the process then needs to leave by itself.
    const before = containers();
    const r = await collect(await harness(asked, 30_000).resume(req));
    note("resume", { ms: r.ms, leaveMs: r.leaveMs, kinds: kinds(r.events), exit: r.exit.code, signal: r.exit.signal });
    await sleep(500);
    note("resume: containers left", containers().filter((c) => !before.includes(c)).length);
    expect(result(r), explain(r)).toMatchObject({ kind: "result", ok: true });
    const answer = result(r);
    expect(answer?.kind === "result" ? answer.text : "").toContain("proof.txt");
    expect(r.exit.code).toBe(0);
  }, TIMEOUT_MS);

  it("a refusal: the command does not run, and the turn goes on", async () => {
    const asked = permissions(false);
    const req = request({ prompt: "Use the bash tool to run exactly this command: echo no > refused.txt\nIf it is refused, do not try again: answer with the single word: refused" });
    const r = await collect(await harness(asked).start(req));
    note("refusal", { ms: r.ms, leaveMs: r.leaveMs, kinds: kinds(r.events), exit: r.exit.code });
    expect(asked.asked.length).toBeGreaterThanOrEqual(1);
    expect(existsSync(join(req.workdir, "refused.txt"))).toBe(false);
    expect(r.events.find((e) => e.kind === "tool" && e.phase === "end")).toMatchObject({ ok: false });
    expect(result(r), explain(r)).toMatchObject({ kind: "result" });
  }, TIMEOUT_MS);

  it("a read run: a command is refused without asking the owner", async () => {
    const asked = permissions(true);
    const req = request({ permission: "read", prompt: "Use the bash tool to run exactly this command: echo no > read-run.txt\nIf it is refused, do not try again: answer with the single word: refused" });
    const before = containers();
    const r = await collect(await harness(asked).start(req));
    note("read run", { ms: r.ms, leaveMs: r.leaveMs, kinds: kinds(r.events), exit: r.exit.code, signal: r.exit.signal });
    await sleep(3000);
    note("read run: containers left after 3 s", containers().filter((c) => !before.includes(c)).length);
    expect(asked.asked).toEqual([]);
    expect(existsSync(join(req.workdir, "read-run.txt"))).toBe(false);
    expect(result(r), explain(r)).toMatchObject({ kind: "result" });
  }, TIMEOUT_MS);

  it.each([300, 15_000])("a cancel in the middle of a command, with a kill grace of %i ms", async (graceMs) => {
    const before = containers();
    const asked = permissions(true);
    const req = request({ prompt: "Use the bash tool to run exactly this command: sleep 300" });
    const handle = await harness(asked).start(req);
    let cancelMs = -1;
    const stop: { done: Promise<void> | null } = { done: null };
    const r = await collect(handle, (ev) => {
      // Once the command was allowed and has started, give it a moment in the sandbox, then stop.
      if (ev.kind === "tool" && ev.phase === "start" && !stop.done) {
        const during = () => containers().filter((c) => !before.includes(c)).length;
        stop.done = (async () => {
          while (asked.asked.length === 0) await sleep(50);
          await sleep(1500);
          note("cancel: containers while the command runs", during());
          const t0 = Date.now();
          await handle.cancel(graceMs);
          cancelMs = Date.now() - t0;
        })();
      }
    });
    await stop.done;
    const left = () => containers().filter((c) => !before.includes(c)).length;
    const leftNow = left();
    await sleep(3000);
    note("cancel", { graceMs, cancelMs, exit: r.exit.code, signal: r.exit.signal, containersLeftAtOnce: leftNow, containersLeftAfter3s: left() });
    expect(stop.done, explain(r)).not.toBeNull();
    // No result follows a cancel.
    expect(result(r)).toBeUndefined();
    expect(cancelMs).toBeGreaterThanOrEqual(0);
  }, TIMEOUT_MS);
});
