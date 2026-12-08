// A sandbox step's network, for real (docs/plans/sandbox-netns.spike.md, sandbox/netns.ts): as a
// slot uid, under the container's seccomp profile and AppArmor, through the product's launcher.
// The step sees `lo` only and reaches itself on it (tests that start a server and connect to it
// work); the API, the proxies, the test Postgres, the live database and the internet are
// unreachable; the egress proxy answers through the relay to its unix socket; and another slot's
// loopback is not this one's; and the step cannot make a user namespace of its own (review M1).
import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import path from "node:path";

import { execCapture } from "@polvo/kernel/harness";
import { dropPrivileges } from "@polvo/kernel/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { defaultIsolationProbes } from "../../src/isolation/index.js";
import { stepInterfaces } from "../../src/isolation/lines-sandbox.js";
import { netnsArgv } from "../../src/sandbox/netns.js";
import { cleanSlot, defaultSlotOps, killUidProcesses, prepareSlot, runStep, sandboxEnv } from "../../src/sandbox/slot.js";
import { DATA, IN_CONTAINER, UNTRUSTED, UNTRUSTED_SWEPT } from "./support.js";

const probes = defaultIsolationProbes();
const MS = 3000;
const SOCKET = path.join(DATA, "untrusted", "egress.sock");
/** A second slot: the pool has four (scripts/test-isolation.mjs). */
const OTHER = { uid: UNTRUSTED.uid + 1, gid: UNTRUSTED.gid + 1 };
const testPgPort = (): number =>
  Number(new URL(process.env.POLVO_TEST_PG_URL ?? "postgres://x@127.0.0.1:5442/x").port || 5432);

/** `argv` as `who` in a fresh namespace (relay to the proxy socket on 4422 when `relay`). */
function inNetns(who: typeof UNTRUSTED, argv: string[], relay = false) {
  const wrapped = netnsArgv(argv, { uid: who.uid, relay: relay ? { port: 4422, socket: SOCKET } : null });
  return dropPrivileges(wrapped[0]!, wrapped.slice(1), who, undefined, { allowUserNamespace: true });
}

const node = (who: typeof UNTRUSTED, script: string, relay = false) => {
  const cmd = inNetns(who, [process.execPath, "-e", script], relay);
  return execCapture(cmd.bin, cmd.args, { env: { PATH: "/usr/bin:/bin" }, cwd: "/", timeoutMs: 15_000 });
};

describe.skipIf(!IN_CONTAINER)("isolation: a sandbox step's own network", () => {
  let dbAddress: string;
  beforeAll(async () => {
    dbAddress = (await lookup("db", { family: 4 })).address;
  });

  it("sees lo only, reaches itself, nothing else, and the egress proxy through the relay", async () => {
    const r = await probes.sandboxNetworkAs(
      UNTRUSTED,
      {
        relayPort: 4422,
        socket: SOCKET,
        targets: [
          ["127.0.0.1", 4420],
          ["127.0.0.1", 4421],
          ["127.0.0.1", 4423],
          ["127.0.0.1", testPgPort()],
          [dbAddress, 5432],
          ["1.1.1.1", 443],
          ["127.0.0.11", 53],
        ],
      },
      MS,
    );
    expect(r.kind, JSON.stringify(r)).toBe("ran");
    if (r.kind !== "ran") return;
    // lo, up with its loopback addresses; anything else only a kernel fallback device, down and
    // without an address (#337), the rule the self-test's line applies.
    expect(r.interfaces.find((i) => i.name === "lo"), JSON.stringify(r.interfaces)).toMatchObject({
      flags: expect.arrayContaining(["UP"]),
      addresses: expect.arrayContaining(["127.0.0.1/8"]),
    });
    expect(stepInterfaces(r.interfaces), JSON.stringify(r.interfaces)).toMatchObject({ ok: true });
    expect(r.self).toBe("connected");
    // Loopback has nothing listening (ECONNREFUSED); everything else has no route (ENETUNREACH).
    for (const t of r.targets)
      expect(t.outcome, t.target).toBe(t.target.startsWith("127.") ? "error ECONNREFUSED" : "error ENETUNREACH");
    // The real proxy, reached through 127.0.0.1:4422 -> its unix socket: no token, so 407.
    expect(r.relay).toMatch(/^HTTP\/1\.1 407 /);    expect(r.userns).toMatch(/^refused .*unshare failed: Operation not permitted/);
  });

  it("runs as the slot uid with no capability, and without a relay nothing listens on 4422", async () => {
    const r = await node(
      UNTRUSTED,
      [
        "const s=require('node:fs').readFileSync('/proc/self/status','utf8');",
        "const c=require('node:net').connect(4422,'127.0.0.1');",
        "c.on('connect',()=>{console.log(process.getuid(),/CapEff:\\s*0+\\n/.test(s),'connected');process.exit(0);});",
        "c.on('error',(e)=>{console.log(process.getuid(),/CapEff:\\s*0+\\n/.test(s),e.code);process.exit(0);});",
      ].join(""),
    );
    expect(r.ok, r.stderr).toBe(true);
    expect(r.stdout.trim()).toBe(`${UNTRUSTED.uid} true ECONNREFUSED`);
  });

  it("a step cannot make a user namespace of its own, so no CAP_NET_ADMIN over nf_tables (review M1)", async () => {
    const cmd = inNetns(UNTRUSTED, ["/bin/sh", "-c", "/usr/bin/unshare -rn /usr/sbin/nft add table ip t"]);
    const r = await execCapture(cmd.bin, cmd.args, { env: { PATH: "/usr/bin:/bin" }, cwd: "/", timeoutMs: 15_000 });
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(/unshare failed: Operation not permitted/);
  });

  it("another slot's loopback is not this one's, and the container's loopback cannot see either", async () => {
    // Slot A listens on 127.0.0.1:20050 in its namespace until killed. Every process of its uid
    // is killed at the end, so it is a uid no other suite file runs as meanwhile (support.ts).
    const cmd = inNetns(UNTRUSTED_SWEPT, [
      process.execPath,
      "-e",
      "require('node:net').createServer((c)=>c.end('a\\n')).listen(20050,'127.0.0.1',()=>console.log('up'));setTimeout(()=>{},20000);",
    ]);
    const a = spawn(cmd.bin, cmd.args, { env: { PATH: "/usr/bin:/bin" }, cwd: "/", detached: true, stdio: ["ignore", "pipe", "pipe"] });
    try {
      await new Promise<void>((resolve, reject) => {
        a.stdout.on("data", (b: Buffer) => b.toString().includes("up") && resolve());
        a.on("exit", (code) => reject(new Error(`slot A's listener exited (${code})`)));
        setTimeout(() => reject(new Error("slot A's listener did not start")), 10_000);
      });
      const b = await node(
        OTHER,
        "const c=require('node:net').connect(20050,'127.0.0.1');c.on('connect',()=>{console.log('connected');process.exit(0);});c.on('error',(e)=>{console.log(e.code);process.exit(0);});",
      );
      expect(b.stdout.trim()).toBe("ECONNREFUSED");
      expect(await probes.connectSelf("127.0.0.1", 20050, MS)).toEqual({ kind: "error", code: "ECONNREFUSED" });
    } finally {
      await killUidProcesses(UNTRUSTED_SWEPT.uid);
    }
  });

  describe("through the product's step runner", () => {
    const ops = defaultSlotOps();
    let p: Awaited<ReturnType<typeof prepareSlot>>;
    beforeAll(async () => {
      p = await prepareSlot(ops, DATA, OTHER.uid);
    });
    afterAll(async () => {
      if (p) expect(await cleanSlot(ops, p, OTHER.uid)).toBe(true);
    });

    it("a check that starts a server and connects to it passes; one that reaches out does not", async () => {
      // What plugin-research's and plugin-github's own tests do: a fixture server on 127.0.0.1:0.
      const script =
        "const net=require('node:net');const s=net.createServer((c)=>c.end('pong'));s.listen(0,'127.0.0.1',()=>{net.connect(s.address().port,'127.0.0.1').on('data',(d)=>{console.log(String(d));process.exit(0);});});";
      const ok = await runStep(ops, {
        p,
        uid: OTHER.uid,
        command: `node -e "${script.replaceAll('"', '\\"')}"`,
        env: sandboxEnv(DATA, p),
        timeoutMs: 20_000,
        network: { kind: "none" },
      });
      expect(ok.code, ok.output).toBe(0);
      expect(ok.output).toContain("pong");
      const out = await runStep(ops, {
        p,
        uid: OTHER.uid,
        command: "bash -c 'exec 3<>/dev/tcp/1.1.1.1/443'",
        env: sandboxEnv(DATA, p),
        timeoutMs: 20_000,
        network: { kind: "none" },
      });
      expect(out.code).not.toBe(0);
      expect(out.output).toMatch(/unreachable/i);
    });
  });
});
