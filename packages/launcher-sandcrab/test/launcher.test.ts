// The Sandcrab launcher pilot (docs/plans/sandcrab-launcher.pilot.md): the launcher conformance
// suite through a real `sandcrab server`, which this file starts as a child through the local
// launcher (`host`, stdin open: `--lifeline-stdin` stops it when this process goes), as polvo
// would on a Mac. Skipped unless POLVO_TEST_SANDCRAB_BIN names a `sandcrab` binary.
//
//   POLVO_TEST_SANDCRAB_BIN        the `sandcrab` binary
//   POLVO_TEST_SANDCRAB_BACKEND    libkrun (default on macOS) or docker (default elsewhere)
//   POLVO_TEST_SANDCRAB_TEMPLATES  Sandcrab's templates directory (with ts-dev: it has node)
//   POLVO_TEST_SANDCRAB_TEMPLATE   default ts-dev
// Passed on to the server when set: SANDCRAB_HOME (libkrun: the home with the helper and the
// libraries), SANDCRAB_TEMPLATE_PINS, SANDCRAB_CRABD.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { connect, type SandcrabClient } from "@sandcrab/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { HarnessEvent } from "@polvo/kernel";
import {
  HOST,
  bindRunLauncher,
  createLocalLauncher,
  runHarnessProcess,
  runIdentity,
  type LaunchHandle,
} from "@polvo/kernel/harness";
import { launcherConformance, registerConformance, tempRunRequest } from "@polvo/kernel/testing";

import { createSandcrabLauncher, type SandcrabLauncher } from "../src/index.js";

const env = process.env;
const BIN = env.POLVO_TEST_SANDCRAB_BIN ?? "";
const BACKEND =
  env.POLVO_TEST_SANDCRAB_BACKEND ?? (process.platform === "darwin" ? "libkrun" : "docker");
const TEMPLATE = env.POLVO_TEST_SANDCRAB_TEMPLATE ?? "ts-dev";
const PROGRAM = "/usr/local/bin/node";
const AS = runIdentity(null, "conformance");
/** The first sandbox may build the template's root file system first (libkrun): minutes. */
const WARM_MS = 600_000;

let dir = "";
/** The server's one mount root (resolved: on a Mac /tmp is /private/tmp). */
let data = "";
let server: LaunchHandle | null = null;
let client: SandcrabClient | null = null;
let launcher: SandcrabLauncher | null = null;

function canConnect(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect(socketPath);
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("error", () => resolve(false));
  });
}

async function startServer(): Promise<string> {
  // Short: the socket path has a 104-byte limit on macOS.
  dir = mkdtempSync(path.join(process.platform === "darwin" ? "/tmp" : tmpdir(), "pscl-"));
  data = path.join(realpathSync(dir), "data");
  mkdirSync(data);
  const socket = path.join(dir, "sock", "server.sock");
  const serverEnv: Record<string, string> = {
    PATH: env.PATH ?? "/usr/bin:/bin",
    HOME: env.HOME ?? "/",
  };
  for (const k of ["SANDCRAB_HOME", "SANDCRAB_TEMPLATE_PINS", "SANDCRAB_CRABD"])
    if (env[k]) serverEnv[k] = env[k];
  const args = [`--backend=${BACKEND}`];
  if (env.POLVO_TEST_SANDCRAB_TEMPLATES)
    args.push("--templates-dir", env.POLVO_TEST_SANDCRAB_TEMPLATES);
  if (BACKEND === "docker") {
    serverEnv.SANDCRAB_HOME = path.join(dir, "home");
    args.push("--state-dir", path.join(dir, "state"));
  }
  args.push("server", "--socket", socket, "--lifeline-stdin", "--mount-root", `${data}:rw`);
  const h = createLocalLauncher().spawn({
    label: "sandcrab-server",
    argv: [BIN, ...args],
    env: serverEnv,
    cwd: "/",
    as: HOST,
    stdin: "open",
  });
  server = h;
  void (async () => {
    for await (const _ of h.stdout); // the server logs to stderr; keep stdout drained
  })();
  const end = Date.now() + 60_000;
  while (!(await canConnect(socket))) {
    if (Date.now() > end)
      throw new Error(`sandcrab server did not listen: ${(await h.exit).stderrTail}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return socket;
}

const ms = (from: number) => Math.round((performance.now() - from) * 10) / 10;
const pct = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))];
const summary = (xs: number[]) => ({
  n: xs.length,
  p50: pct(xs, 0.5),
  p95: pct(xs, 0.95),
  max: Math.max(...xs),
});

describe.skipIf(!BIN)(`the Sandcrab launcher on ${BACKEND}`, () => {
  beforeAll(async () => {
    const socket = await startServer();
    client = await connect({ socketPath: socket, clientName: "polvo-pilot" });
    launcher = createSandcrabLauncher({
      client,
      local: createLocalLauncher(),
      template: TEMPLATE,
      owner: `pilot-${process.pid}`,
      mountRoots: [{ path: data, mode: "rw" }],
      sandboxUser: "peer",
    });
    await launcher.ready();
    // The first sandbox may wait for the template's root file system; time it apart.
    const t = performance.now();
    const sb = await client.createSandbox({ template: TEMPLATE });
    console.log(`SANDCRAB_PILOT first sandbox create: ${ms(t)} ms`);
    await sb.destroy();
  }, WARM_MS);

  afterAll(async () => {
    await launcher?.close();
    await client?.close();
    if (server) {
      server.end(); // the lifeline: the server stops and destroys every sandbox it made
      const stopped = await Promise.race([
        server.exit,
        new Promise((r) => setTimeout(r, 20_000, null)),
      ]);
      if (!stopped) await server.cancel(2000);
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it("reads the server's capabilities", () => {
    const caps = launcher!.capabilities();
    console.log(`SANDCRAB_PILOT capabilities: ${JSON.stringify(caps)}`);
    expect(caps.backend).toBe(`sandcrab:${BACKEND}`);
  });

  registerConformance(
    launcherConformance(() => launcher!, { as: AS, program: PROGRAM }),
    it,
  );

  it("mounts a folder at the same path, rw or ro", async () => {
    const rw = path.join(data, "rw");
    const ro = path.join(data, "ro");
    mkdirSync(rw);
    mkdirSync(ro);
    const write = (folder: string, mode: "rw" | "ro") =>
      launcher!.exec({
        label: "pilot-folders",
        argv: [
          PROGRAM,
          "-e",
          "require('fs').writeFileSync(process.cwd()+'/f', 'from the sandbox')",
        ],
        env: { PATH: "/usr/bin:/bin" },
        cwd: folder,
        as: AS,
        folders: [{ path: folder, mode }],
        timeoutMs: 30_000,
      });
    expect((await write(rw, "rw")).code).toBe(0);
    expect(readFileSync(path.join(rw, "f"), "utf8")).toBe("from the sandbox");
    const refused = await write(ro, "ro");
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toMatch(/EROFS|read-only/);
  });

  it("network: none reaches nothing; endpoints reach the declared host port", async () => {
    const srv = net.createServer((c) => c.end("pong"));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as net.AddressInfo).port;
    const dial = `require('net').connect(${port},'127.0.0.1').on('data',d=>process.stdout.write(d)).on('error',e=>{process.stderr.write(e.code);process.exit(3)})`;
    const spec = {
      label: "pilot-net",
      argv: [PROGRAM, "-e", dial],
      env: {},
      cwd: "/",
      as: AS,
      timeoutMs: 30_000,
    };
    try {
      const none = await launcher!.exec(spec);
      expect(none.code).toBe(3);
      const endpoints = await launcher!.exec({
        ...spec,
        network: { kind: "endpoints", endpoints: [{ port }] },
      });
      expect(endpoints.code).toBe(0);
      expect(Buffer.from(endpoints.stdout).toString()).toBe("pong");
    } finally {
      srv.close();
    }
  });

  it("a harness run end to end: runHarnessProcess through the launcher bound for runs, in a sandbox", async () => {
    // The run's folders under the mount root, at the same path in the sandbox.
    const root = path.join(data, "run-e2e");
    const [workdir, home, runDir] = ["work", "home", "run"].map((n) => path.join(root, n));
    for (const d of [workdir!, home!, runDir!]) mkdirSync(d, { recursive: true });
    const base = tempRunRequest();
    rmSync(path.join(base.workdir, ".."), { recursive: true, force: true }); // its own temp folders go unused
    const req = { ...base, workdir: workdir!, home: home!, runDir: runDir! };
    // A fake harness: reads the prompt, leaves a file in its working folder, answers in JSON lines.
    const cli = [
      "let p='';process.stdin.on('data',d=>p+=d).on('end',()=>{",
      "require('fs').writeFileSync('seen.txt',p);",
      "console.log(JSON.stringify({type:'result',text:'got '+p,cwd:process.cwd()}));});",
    ].join("");
    // This server runs as the test's own user (`peer`): a run identity with a group, not a pool uid.
    const l = launcher!;
    const unbind = bindRunLauncher({ ...l, spawn: (spec) => l.spawn({ ...spec, as: AS }) });
    const events: HarnessEvent[] = [];
    try {
      const h = runHarnessProcess({
        req,
        prepared: { argv: [PROGRAM, "-e", cli], env: { HOME: home! }, stdin: "hello", cleanup: () => Promise.resolve() },
        name: "fake",
        map: (m) =>
          m.type === "result"
            ? [{ kind: "result", ok: true, text: `${String(m.text)} in ${String(m.cwd)}`, stopReason: "end_turn" }]
            : [],
      });
      for await (const ev of h.events) events.push(ev);
      expect((await h.exit).code).toBe(0);
    } finally {
      unbind();
    }
    expect(events).toEqual([{ kind: "result", ok: true, text: `got hello in ${workdir}`, stopReason: "end_turn" }]);
    expect(readFileSync(path.join(workdir!, "seen.txt"), "utf8")).toBe("hello");
  });

  it("the server's self-test proves isolation; the launcher says so", async () => {
    const t = performance.now();
    await launcher!.ready({ selftest: true });
    const caps = launcher!.capabilities();
    console.log(`SANDCRAB_PILOT self-test: ${ms(t)} ms, ${JSON.stringify(caps)}`);
    expect(caps.isolation).toEqual({ ok: true, reason: null });
  }, 300_000);

  it("measures spawn-to-first-byte and exec latency", async () => {
    const l = launcher!;
    const base = { label: "pilot-numbers", cwd: "/", as: AS, env: { PATH: "/usr/bin:/bin" } };
    const firstByte: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t = performance.now();
      const h = l.spawn({
        ...base,
        folders: [],
        argv: [PROGRAM, "-e", "process.stdout.write('x')"],
      });
      for await (const _ of h.stdout) {
        firstByte.push(ms(t));
        break;
      }
      await h.exit;
    }
    const exec: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t = performance.now();
      const r = await l.exec({ ...base, argv: ["/bin/true"], timeoutMs: 30_000 });
      exec.push(ms(t));
      expect(r.code).toBe(0);
    }
    const sb = await client!.createSandbox({ template: TEMPLATE });
    const warm: number[] = [];
    try {
      for (let i = 0; i < 20; i++) {
        const t = performance.now();
        await sb.exec({ argv: ["/bin/true"], env: {}, timeoutMs: 30_000 });
        warm.push(ms(t));
      }
    } finally {
      await sb.destroy();
    }
    console.log(
      `SANDCRAB_PILOT numbers: ${JSON.stringify({ spawnFirstByte: summary(firstByte), adapterExec: summary(exec), warmSdkExec: summary(warm) })}`,
    );
  }, 300_000);
});
