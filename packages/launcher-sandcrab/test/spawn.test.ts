// A run whose server stops under it (a restart, an upgrade) ends as a lost run with a line that
// says so, not as a plain SIGTERM or the code 0 of a CLI that exits cleanly on SIGTERM; one that
// ends by itself keeps its exit. Both transports (plain and duplex) then show the one lost-sandbox
// error. A fake SDK client.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ProcessExit, SandcrabClient } from "@sandcrab/sdk";
import { afterAll, describe, expect, it } from "vitest";

import type { HarnessEvent } from "@polvo/kernel";
import {
  createLocalLauncher,
  runHarnessDuplex,
  runHarnessProcess,
  runIdentity,
  type LaunchSpec,
  type Launcher,
} from "@polvo/kernel/harness";
import { tempRunRequest } from "@polvo/kernel/testing";

import { createSandcrabLauncher } from "../src/index.js";
import { RESTART_LINE } from "../src/map.js";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "pscl-spawn-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const EXIT: ProcessExit = {
  code: null,
  signal: "SIGTERM",
  stderrTail: "",
  spawnError: null,
  rejected: null,
  unavailable: false,
  lost: false,
  timedOut: false,
  cancelled: true,
  overflow: false,
  treeClean: true,
};

/** A client whose one sandbox runs a process that ends with `exit` when `end` is called. */
function fakeServer() {
  const listeners: Record<string, (() => void)[]> = {};
  let end!: (e: ProcessExit) => void;
  const exited = new Promise<ProcessExit>((r) => (end = r));
  let destroyed = 0;
  const sandbox = {
    id: "sb1",
    keepAlive: () => () => {},
    spawn: () => ({
      // Open until the process ends, as a real one's is.
      stdout: {
        [Symbol.asyncIterator]: () => ({
          next: () => exited.then(() => ({ done: true as const, value: undefined })),
        }),
      },
      write: () => {},
      end: () => {},
      cancel: () => Promise.resolve(),
      cancelled: () => false,
      started: Promise.resolve(true),
      exit: exited,
    }),
    destroy() {
      destroyed++;
      return Promise.resolve(true);
    },
  };
  const client = {
    on(event: string, fn: () => void) {
      (listeners[event] ??= []).push(fn);
      return client;
    },
    createSandbox: () => Promise.resolve(sandbox),
    capabilitiesSnapshot: () => ({ isolation: { ok: true, reason: null } }),
  } as unknown as SandcrabClient;
  return {
    client,
    stop: () => (listeners.shutdown ?? []).forEach((fn) => fn()),
    end,
    destroyed: () => destroyed,
  };
}

const spec = (): LaunchSpec => ({
  label: "run:r1",
  argv: ["/opt/cli"],
  env: { HOME: root },
  cwd: root,
  as: runIdentity({ uid: 61001, gid: 61001 }),
  folders: [{ path: root, mode: "rw", role: "workdir" }],
});

const launcherOf = (client: SandcrabClient) =>
  createSandcrabLauncher({
    client,
    local: createLocalLauncher(),
    template: "polvo",
    owner: "test",
    mountRoots: [{ path: path.dirname(root), mode: "rw" }], // the run's folder is inside a root, never one
    sandboxUser: "runAs",
  });

describe("a spawn when the server stops", () => {
  it("a process the stop ended exits as lost, with the restart line; the sandbox is destroyed", async () => {
    const s = fakeServer();
    const h = launcherOf(s.client).spawn(spec());
    await new Promise((r) => setTimeout(r, 10));
    s.stop();
    s.end({ ...EXIT, stderrTail: "bye" });
    expect(await h.exit).toEqual({
      code: null,
      signal: null,
      stderrTail: `bye\n${RESTART_LINE}`,
      spawnError: null,
      unavailable: false,
    });
    expect(s.destroyed()).toBe(1);
  });

  it("with no stop, a signal is the process's own exit", async () => {
    const s = fakeServer();
    const h = launcherOf(s.client).spawn(spec());
    s.end(EXIT);
    expect(await h.exit).toMatchObject({ code: null, signal: "SIGTERM", stderrTail: "" });
  });

  it("a process that exited with a code before the stop keeps its code", async () => {
    const s = fakeServer();
    const h = launcherOf(s.client).spawn(spec());
    await new Promise((r) => setTimeout(r, 10));
    s.stop();
    s.end({ ...EXIT, code: 0, signal: null, cancelled: false });
    expect(await h.exit).toMatchObject({ code: 0, signal: null });
  });
});

describe("a spawn when the server stops: the program's own answer to the stop", () => {
  it("a program that answers the server's cancel with code 0 exits as lost, with the restart line", async () => {
    const s = fakeServer();
    const h = launcherOf(s.client).spawn(spec());
    await new Promise((r) => setTimeout(r, 10));
    s.stop();
    s.end({ ...EXIT, code: 0, signal: null, cancelled: true });
    expect(await h.exit).toEqual({
      code: null,
      signal: null,
      stderrTail: RESTART_LINE,
      spawnError: null,
      unavailable: false,
    });
  });

  it("polvo's own cancel answered with code 0 keeps its code, even during a stop", async () => {
    const s = fakeServer();
    const h = launcherOf(s.client).spawn(spec());
    await new Promise((r) => setTimeout(r, 10));
    const cancel = h.cancel(100);
    s.stop();
    s.end({ ...EXIT, code: 0, signal: null, cancelled: true });
    await cancel;
    expect(await h.exit).toMatchObject({ code: 0, signal: null, stderrTail: "" });
  });
});

describe("a harness run when the server stops: one lost-sandbox error, on either transport", () => {
  const LOST =
    "cli was lost: its sandbox went away (the sandbox service restarted, or the sandbox was stopped), so how it ended is not known. Start it again.";

  /** A run request whose folders are inside the test's mount root, as the space's run user. */
  function request() {
    const base = tempRunRequest({ runAs: { uid: 61001, gid: 61001 } });
    rmSync(path.join(base.workdir, ".."), { recursive: true, force: true }); // its own temp folders go unused
    const dir = mkdtempSync(path.join(root, "run-"));
    const [workdir, home, runDir] = ["work", "home", "run"].map((n) => path.join(dir, n)) as [string, string, string];
    for (const d of [workdir, home, runDir]) mkdirSync(d);
    return { ...base, workdir, home, runDir };
  }
  const prepared = (home: string) => ({
    argv: ["/opt/cli"],
    env: { HOME: home },
    stdin: "the prompt",
    cleanup: () => Promise.resolve(),
  });

  async function eventsOf(h: { events: AsyncIterable<HarnessEvent>; exit: Promise<unknown> }) {
    const out: HarnessEvent[] = [];
    for await (const ev of h.events) out.push(ev);
    await h.exit;
    return out;
  }

  /** The server stops 10 ms into the run, and the program answers its cancel with code 0. */
  async function stopped(start: (launcher: Launcher) => { events: AsyncIterable<HarnessEvent>; exit: Promise<unknown> }) {
    const s = fakeServer();
    const h = start(launcherOf(s.client));
    const events = eventsOf(h);
    await new Promise((r) => setTimeout(r, 10));
    s.stop();
    s.end({ ...EXIT, code: 0, signal: null, cancelled: true });
    return events;
  }

  it("plain (runHarnessProcess)", async () => {
    const req = request();
    const events = await stopped((launcher) =>
      runHarnessProcess({ req, prepared: prepared(req.home), name: "cli", map: () => [], launcher }),
    );
    expect(events).toEqual([{ kind: "error", message: LOST, fatal: true }]);
  });

  it("duplex (runHarnessDuplex, an ACP-like drive that reads until the peer goes)", async () => {
    const req = request();
    const events = await stopped((launcher) =>
      runHarnessDuplex({
        req,
        prepared: prepared(req.home),
        name: "cli",
        drive: async (t) => {
          for await (const line of t.lines) void line;
        },
        settleMs: 50,
        launcher,
      }),
    );
    expect(events).toEqual([{ kind: "error", message: LOST, fatal: true }]);
  });
});
