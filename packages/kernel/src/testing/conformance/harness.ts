// Harness conformance (HAR-5). Every harness plugin runs this against its adapter with a fake
// binary and recorded fixtures: no network, no real CLI. The kernel's own fake harness passes it
// too, which is what makes the fake a fair stand-in.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import { bindLauncher } from "../../harness/bound.js";
import { runIdentity } from "../../harness/launcher.js";
import { createRunWatchdog } from "../../harness/watchdog.js";
import {
  HARNESS_ID_RE,
  harnessCapabilitiesSchema,
  harnessEventSchema,
  harnessHealthSchema,
  harnessModelSchema,
  type Harness,
  type HarnessEvent,
  type RunRequest,
} from "../../points/harness.js";
import { createFakeLauncher } from "../fake-launcher.js";
import { collectRun, listFiles } from "../runs.js";
import { check, type ConformanceCase, runConformance } from "./core.js";

/** `path` is strictly inside `dir`. */
function isInside(dir: string, path: string | undefined): boolean {
  if (!path) return false;
  const rel = relative(dir, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * What the suite asks the harness to do.
 * - `reply`: answer with text and a successful result.
 * - `resume`: the same, continuing the conversation in `req.conversationId` (the fixture sets it).
 * - `tool`: use at least one of the harness's own tools, then succeed.
 * - `error`: report a failed result (`ok: false`).
 * - `crash`: the process dies without a result.
 * - `hang`: emit at least one event, then never end until cancelled.
 */
export type HarnessScenario = "reply" | "resume" | "tool" | "error" | "crash" | "hang";
export const HARNESS_SCENARIOS: HarnessScenario[] = [
  "reply",
  "resume",
  "tool",
  "error",
  "crash",
  "hang",
];

export interface HarnessFixtures {
  /**
   * A fresh, complete request for the scenario, with the adapter arranged (fake binary, fixture
   * file, env) so that the scenario happens when the suite calls `start`, or `resume` for
   * `resume`. Called once per run; use new directories each time (`tempRunRequest`).
   */
  request(scenario: HarnessScenario): RunRequest | Promise<RunRequest>;
  /**
   * Where the fake binary records what it was started with, for a request: a JSON-lines file
   * whose first line is `{ argv, env, cwd }` (`FAKE_ACP_RECORD`). When given, the secret check
   * also runs against the argv the child really got, after the `reply` run.
   */
  recordFile?: (req: RunRequest) => string;
  /** Scenarios this harness cannot be made to perform. Say why in the plugin's README. */
  skip?: HarnessScenario[];
  /** Values that must never appear in argv, besides each request's MCP token. */
  secrets?: string[];
  /** A probe that is expected to answer `ok`. */
  probe?: { binary?: string; env: Record<string, string> };
  /** Stop must end a run within this long (CHAT-14). Default 10 000. */
  cancelWithinMs?: number;
  /** The harness runs in this process and starts no child (a fake): the launcher check is skipped. */
  inProcess?: boolean;
}

const kinds = (events: HarnessEvent[]) => events.map((e) => e.kind);

function assertWellFormed(events: HarnessEvent[]): void {
  events.forEach((ev, i) => {
    const parsed = harnessEventSchema.safeParse(ev);
    assert.ok(parsed.success, `event ${i} (${ev.kind}) is malformed: ${parsed.error?.message}`);
  });
  const results = events.filter((e) => e.kind === "result");
  assert.ok(results.length <= 1, "more than one result event");
  if (results.length === 1)
    assert.equal(events.at(-1)?.kind, "result", "result must be the last event");
  assert.ok(
    events.filter((e) => e.kind === "conversation").length <= 1,
    "more than one conversation event",
  );
  const turns = events.flatMap((e) => (e.kind === "turn" ? [e.n] : []));
  assert.deepEqual(
    turns,
    [...turns].sort((a, b) => a - b),
    "turn numbers must not go down",
  );
}

function assertMatchesCapabilities(h: Harness, events: HarnessEvent[]): void {
  const c = h.capabilities;
  const costs = events.flatMap((e) => (e.kind === "cost" ? [e] : []));
  if (c.cost === "none")
    assert.equal(costs.length, 0, "capabilities.cost is 'none' but cost events were emitted");
  if (c.cost === "exact")
    assert.ok(
      costs.some((e) => !e.estimated),
      "capabilities.cost is 'exact' but no exact cost event was emitted",
    );
  if (c.cost === "estimated") {
    assert.ok(costs.length > 0, "capabilities.cost is 'estimated' but no cost event was emitted");
    assert.ok(
      costs.every((e) => e.estimated),
      "capabilities.cost is 'estimated' but a cost event claims to be exact",
    );
  }
  if (!c.usage)
    assert.ok(
      !kinds(events).includes("usage"),
      "capabilities.usage is false but usage events were emitted",
    );
  if (!c.contextUsage)
    assert.ok(
      !kinds(events).includes("context"),
      "capabilities.contextUsage is false but context events were emitted",
    );
  if (c.compaction === "engine")
    assert.ok(
      !kinds(events).includes("compacted"),
      "capabilities.compaction is 'engine' but the harness reported compacting itself",
    );
  if (!c.textDeltas)
    assert.ok(
      events.every((e) => e.kind !== "text" || !e.delta),
      "capabilities.textDeltas is false but a text delta was emitted",
    );
}

/** The fixture's secrets and the request's MCP token: never on argv. */
const secretsOf = (fixtures: HarnessFixtures, req: RunRequest) => [
  ...(fixtures.secrets ?? []),
  ...(req.mcp ? [req.mcp.token] : []),
];

/** The argv the child really got (`HarnessFixtures.recordFile`) holds none of `secrets`. */
function assertRecordedArgv(file: string, secrets: string[]): void {
  const first = readFileSync(file, "utf8").split("\n")[0] ?? "";
  const recorded = JSON.parse(first) as { argv?: unknown };
  assert.ok(Array.isArray(recorded.argv), `${file} does not start with the recorded argv`);
  const argv = (recorded.argv as unknown[]).map(String).join("\u0000");
  for (const secret of secrets)
    assert.ok(
      !argv.includes(secret),
      "a secret reached the child's argv, where every local user can read it",
    );
}

/** The checks. `make` builds a fresh harness for each. */
export function harnessConformance(
  make: () => Harness | Promise<Harness>,
  fixtures: HarnessFixtures,
): ConformanceCase[] {
  const skip = new Set(fixtures.skip ?? []);
  const cancelWithinMs = fixtures.cancelWithinMs ?? 10_000;
  const cases: ConformanceCase[] = [];
  const add = (name: string, needs: HarnessScenario[], run: (h: Harness) => Promise<void>) => {
    if (needs.some((s) => skip.has(s))) return;
    cases.push(check(`harness: ${name}`, async () => run(await make())));
  };

  add("declares an id, a name, capabilities and model hosts", [], (h) => {
    assert.match(h.id, HARNESS_ID_RE);
    assert.ok(h.name.length > 0, "name is empty");
    const caps = harnessCapabilitiesSchema.safeParse(h.capabilities);
    assert.ok(caps.success, `capabilities: ${caps.error?.message}`);
    assert.ok(
      Array.isArray(h.modelHosts) &&
        h.modelHosts.every((x) => typeof x === "string" && x.length > 0 && !x.includes("/")),
      "modelHosts must be bare host names",
    );
    return Promise.resolve();
  });

  add("lists its models", [], async (h) => {
    const models = await h.models();
    assert.ok(models.length > 0, "models() is empty");
    for (const m of models) {
      const parsed = harnessModelSchema.safeParse(m);
      assert.ok(parsed.success, `model ${m.id}: ${parsed.error?.message}`);
    }
    assert.equal(new Set(models.map((m) => m.id)).size, models.length, "model ids must be unique");
  });

  add("probe answers without throwing, also for a missing binary", [], async (h) => {
    if (fixtures.probe) {
      const ok = await h.probe(fixtures.probe);
      assert.ok(harnessHealthSchema.safeParse(ok).success, "probe result is malformed");
      assert.equal(ok.status, "ok", `the fixture probe should be ok: ${ok.message}`);
    }
    const missing = await h.probe({
      binary: "/nonexistent/polvo-conformance-missing-binary",
      env: fixtures.probe?.env ?? { PATH: "/usr/bin:/bin" },
    });
    assert.ok(harnessHealthSchema.safeParse(missing).success, "probe result is malformed");
    assert.equal(missing.status, "unavailable");
    assert.ok(missing.message.length > 0, "an unavailable probe must say what to do");
  });

  add(
    "prepare builds a command with no secret in argv, and cleanup removes what it wrote",
    ["reply"],
    async (h) => {
      const req = await fixtures.request("reply");
      const before = { work: listFiles(req.workdir), run: listFiles(req.runDir) };
      const sentinel = `leak-${Math.random().toString(36).slice(2)}`;
      process.env.POLVO_CONFORMANCE_SENTINEL = sentinel;
      let prepared;
      try {
        prepared = await h.prepare(req);
      } finally {
        delete process.env.POLVO_CONFORMANCE_SENTINEL;
      }
      try {
        assert.ok(
          prepared.argv.length > 0 && prepared.argv.every((a) => typeof a === "string"),
          "argv must be a non-empty list of strings",
        );
        const argv = prepared.argv.join("\u0000");
        for (const secret of secretsOf(fixtures, req)) {
          assert.ok(
            !argv.includes(secret),
            "a secret appears in argv, where every local user can read it",
          );
        }
        // A duplex harness sends the prompt after spawn, so its `prepared.stdin` is absent.
        if (prepared.stdin?.includes(req.prompt))
          assert.ok(!argv.includes(req.prompt), "the prompt is on stdin and on argv");
        for (const [k, v] of Object.entries(req.env)) {
          // The one exception: a run's own HOME, inside its run directory (removed by cleanup).
          if (k === "HOME" && isInside(req.runDir, prepared.env.HOME)) continue;
          assert.equal(prepared.env[k], v, `prepare changed or dropped env ${k}`);
        }
        assert.ok(
          !Object.values(prepared.env).includes(sentinel) && !argv.includes(sentinel),
          "prepare leaked the host's process.env into the child",
        );
      } finally {
        await prepared.cleanup();
      }
      assert.deepEqual(listFiles(req.workdir), before.work, "cleanup left files in the workdir");
      assert.deepEqual(
        listFiles(req.runDir),
        before.run,
        "cleanup left files in the run directory",
      );
      await prepared.cleanup(); // twice is safe
    },
  );

  add("a run starts exactly one process, through the launcher, as the run", ["reply"], async (h) => {
    if (fixtures.inProcess) return;
    const launcher = createFakeLauncher();
    const unbind = bindLauncher(launcher);
    try {
      const req = await fixtures.request("reply");
      const { events } = await collectRun(await h.start(req));
      assert.equal(events.at(-1)?.kind, "result", `expected a result last, got: ${kinds(events).join(", ")}`);
      const spawns = launcher.spawns();
      assert.equal(spawns.length, 1, `a run must start exactly one process, started ${spawns.length}`);
      const spec = spawns[0]!;
      assert.deepEqual(spec.as, runIdentity(req.runAs), "the run's process must run as the run");
      assert.equal(spec.cwd, resolve(req.workdir), "the run's process must start in its workdir");
      for (const [k, v] of Object.entries(req.env)) {
        // As for `prepare`: a run's own HOME, inside its run directory, is the one exception.
        if (k === "HOME" && isInside(req.runDir, spec.env.HOME)) continue;
        assert.equal(spec.env[k], v, `the process env changed or dropped ${k}`);
      }
    } finally {
      unbind();
    }
  });

  add("start streams a conversation id, text and exactly one result", ["reply"], async (h) => {
    const req = await fixtures.request("reply");
    const before = { work: listFiles(req.workdir), run: listFiles(req.runDir) };
    const { events, exit } = await collectRun(await h.start(req));
    assertWellFormed(events);
    assertMatchesCapabilities(h, events);
    const result = events.at(-1);
    assert.ok(
      result?.kind === "result" && result.ok,
      `expected a successful result last, got: ${kinds(events).join(", ")}`,
    );
    assert.ok(
      events.some((e) => e.kind === "text"),
      "no text event",
    );
    const conv = events.findIndex((e) => e.kind === "conversation");
    if (h.capabilities.resume) {
      assert.ok(conv !== -1, "a harness that can resume must report its conversation id");
      const firstText = events.findIndex((e) => e.kind === "text");
      assert.ok(conv < firstText, "the conversation id must come before any text");
    }
    assert.ok(
      "code" in exit && "signal" in exit && typeof exit.stderrTail === "string",
      "exit is malformed",
    );
    if (fixtures.recordFile) assertRecordedArgv(fixtures.recordFile(req), secretsOf(fixtures, req));
    assert.deepEqual(listFiles(req.runDir), before.run, "the run left files in the run directory");
    assert.deepEqual(
      listFiles(req.workdir),
      before.work,
      "the run left harness config files in the workdir",
    );
  });

  add(
    "resume continues the given conversation, or refuses when it cannot",
    ["resume"],
    async (h) => {
      const req = await fixtures.request("resume");
      if (!h.capabilities.resume) {
        await assert.rejects(
          Promise.resolve().then(() => h.resume(req)),
          "resume must reject when capabilities.resume is false",
        );
        return;
      }
      assert.ok(req.conversationId, "the resume fixture must set conversationId");
      const { events } = await collectRun(await h.resume(req));
      assertWellFormed(events);
      for (const e of events)
        if (e.kind === "conversation")
          assert.equal(e.id, req.conversationId, "resume reported a different conversation id");
      assert.equal(
        events.at(-1)?.kind,
        "result",
        `expected a result last, got: ${kinds(events).join(", ")}`,
      );
    },
  );

  add(
    "resume without a conversation id is an error event, not a throw or a process",
    ["reply"],
    async (h) => {
      if (!h.capabilities.resume) return;
      const req = { ...(await fixtures.request("reply")), conversationId: null };
      const { events } = await collectRun(await h.resume(req));
      assert.ok(
        events.some((e) => e.kind === "error" && e.fatal),
        "expected a fatal error event",
      );
      assert.ok(!kinds(events).includes("result"));
    },
  );

  add("tool calls come in pairs", ["tool"], async (h) => {
    const { events } = await collectRun(await h.start(await fixtures.request("tool")));
    assertWellFormed(events);
    const open = new Map<string, string>();
    let pairs = 0;
    for (const e of events) {
      if (e.kind !== "tool") continue;
      if (e.phase === "start") {
        assert.ok(!open.has(e.callId), `tool call ${e.callId} started twice`);
        open.set(e.callId, e.name);
      } else if (e.phase === "update") {
        assert.equal(open.get(e.callId), e.name, `tool update ${e.callId} is not of an open call`);
      } else {
        assert.equal(open.get(e.callId), e.name, `tool end ${e.callId} has no matching start`);
        assert.equal(typeof e.ok, "boolean", "a tool end must say whether it worked");
        open.delete(e.callId);
        pairs += 1;
      }
    }
    assert.ok(pairs > 0, "the tool scenario produced no tool call");
    assert.equal(open.size, 0, "a tool call never ended");
    assert.equal(events.at(-1)?.kind, "result");
  });

  add("a failed result is reported, not thrown", ["error"], async (h) => {
    const { events } = await collectRun(await h.start(await fixtures.request("error")));
    assertWellFormed(events);
    const result = events.find((e) => e.kind === "result");
    assert.ok(
      result?.kind === "result" && !result.ok,
      `expected a result with ok false, got: ${kinds(events).join(", ")}`,
    );
    assert.ok(result.stopReason.length > 0, "a failed result needs a stop reason");
  });

  add(
    "a crash ends the stream with a fatal error and keeps the exit code",
    ["crash"],
    async (h) => {
      const { events, exit } = await collectRun(await h.start(await fixtures.request("crash")));
      assertWellFormed(events);
      assert.ok(!kinds(events).includes("result"), "a crashed run must not report a result");
      const last = events.at(-1);
      assert.ok(
        last?.kind === "error" && last.fatal,
        `expected a fatal error last, got: ${kinds(events).join(", ")}`,
      );
      assert.ok(exit.code !== 0 || exit.signal !== null, "the exit should show the crash");
    },
  );

  add("cancel stops a hanging run", ["hang"], async (h) => {
    const handle = await h.start(await fixtures.request("hang"));
    const seen: HarnessEvent[] = [];
    let first = () => {};
    const gotFirst = new Promise<void>((r) => {
      first = r;
    });
    const reader = (async () => {
      for await (const ev of handle.events) {
        seen.push(ev);
        first();
      }
    })();
    await gotFirst;
    const started = Date.now();
    await handle.cancel(300);
    await reader;
    const exit = await handle.exit;
    assert.ok(Date.now() - started < cancelWithinMs, `cancel took ${Date.now() - started} ms`);
    assert.ok(!kinds(seen).includes("result"), "a cancelled run must not report a result");
    assert.ok(typeof exit.stderrTail === "string");
    await handle.cancel(); // idempotent, also after the end
  });

  add("the idle timeout ends a silent run", ["hang"], async (h) => {
    const handle = await h.start(await fixtures.request("hang"));
    const watchdog = createRunWatchdog(
      { timeoutMs: 20_000, idleTimeoutMs: 400 },
      () => void handle.cancel(300),
    );
    for await (const _ev of handle.events) watchdog.touch();
    watchdog.stop();
    await handle.exit;
    assert.equal(watchdog.expired, "idle", "the run ended before the idle timeout could fire");
  });

  return cases;
}

/** Runs the suite outside a test runner. Throws `ConformanceError` naming every failed check. */
export const runHarnessConformance = (harness: Harness, fixtures: HarnessFixtures) =>
  runConformance(harnessConformance(() => harness, fixtures));
