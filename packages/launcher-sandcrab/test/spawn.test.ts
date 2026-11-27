// A run whose server stops under it (a restart, an upgrade) ends as a lost run with a line that
// says so, not as a plain SIGTERM; one that ends by itself keeps its exit. A fake SDK client.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ProcessExit, SandcrabClient } from "@sandcrab/sdk";
import { afterAll, describe, expect, it } from "vitest";

import { createLocalLauncher, runIdentity, type LaunchSpec } from "@polvo/kernel/harness";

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
      stdout: (async function* () {})(),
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
