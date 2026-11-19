// The network wall, for real (polvo.nft, design 3.3): a pool uid reaches the three proxies, the
// test Postgres, a run slot's port and an ephemeral port on loopback, and nothing else; a sandbox
// slot's uid reaches the egress proxy only; every refusal is the firewall's ("No route to host");
// nobody inside the container can change the table. The connections are made by the boot
// self-test's own probe (`defaultIsolationProbes().connectAs`: the kernel's privilege drop, then
// one TCP connect). The proxies and the test Postgres are the running API's and test-db's.
import { lookup } from "node:dns/promises";

import { execCapture } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { defaultIsolationProbes } from "../../src/isolation/index.js";
import type { ConnectOutcome, ProbeListener } from "../../src/isolation/index.js";
import { A, IN_CONTAINER, OUTSIDE_POOL, UNTRUSTED, as, shAs } from "./support.js";

const probes = defaultIsolationProbes();
const MS = 3000;
/** The firewall's answer: `reject with icmpx admin-prohibited` reads as EHOSTUNREACH (spike S1). */
const REFUSED: ConnectOutcome = { kind: "error", code: "EHOSTUNREACH" };
const CONNECTED: ConnectOutcome = { kind: "connected" };
const testPgPort = (): number =>
  Number(new URL(process.env.POLVO_TEST_PG_URL ?? "postgres://x@127.0.0.1:5442/x").port || 5432);

describe.skipIf(!IN_CONTAINER)("isolation: the network wall", () => {
  /** Listeners of this file: a run slot's port and one in the ephemeral range. */
  let slot: ProbeListener;
  let ephemeral: ProbeListener;
  let dbAddress: string;

  beforeAll(async () => {
    // The last port of slot 0 (20000-20099): nothing of the product listens there.
    slot = await probes.listen(20099);
    const range = await probes.ephemeralRange();
    if (!range) throw new Error("cannot read the ephemeral port range");
    // A free port near the top of the range, as a test server bound to port 0 would get.
    for (let p = range[1]; p > range[1] - 200 && !ephemeral; p--)
      ephemeral = (await probes.listen(p).catch(() => null))!;
    if (!ephemeral) throw new Error("no free ephemeral port");
    // The live database, on the stack's network: the service user resolves and reaches it.
    dbAddress = (await lookup("db", { family: 4 })).address;
  });

  afterAll(async () => {
    await slot?.close();
    await ephemeral?.close();
  });

  it("the controls: the service user itself reaches the API, the live database and the test Postgres", async () => {
    expect(await probes.connectSelf("127.0.0.1", 4420, MS)).toEqual(CONNECTED);
    expect(await probes.connectSelf(dbAddress, 5432, MS)).toEqual(CONNECTED);
    expect(await probes.connectSelf("127.0.0.1", testPgPort(), MS)).toEqual(CONNECTED);
  });

  it.for([
    ["the tool proxy", 4421],
    ["the egress proxy", 4422],
    ["the model proxy", 4423],
  ] as const)("a pool uid reaches %s (127.0.0.1:%i)", async ([, port]) => {
    expect(await probes.connectAs(A, "127.0.0.1", port, MS)).toEqual(CONNECTED);
  });

  it("a pool uid reaches the test Postgres, a run slot's port and an ephemeral port", async () => {
    expect(await probes.connectAs(A, "127.0.0.1", testPgPort(), MS)).toEqual(CONNECTED);
    const before = slot.accepted();
    expect(await probes.connectAs(A, "127.0.0.1", slot.port, MS)).toEqual(CONNECTED);
    expect(slot.accepted()).toBe(before + 1);
    expect(await probes.connectAs(A, "127.0.0.1", ephemeral.port, MS)).toEqual(CONNECTED);
  });

  it("a pool uid is refused the API and the pages listener, on loopback and on the container's own address", async () => {
    for (const port of [4420, 4430]) {
      expect(await probes.connectAs(A, "127.0.0.1", port, MS), `127.0.0.1:${port}`).toEqual(
        REFUSED,
      );
      expect(await probes.connectAs(A, "localhost", port, MS), `localhost:${port}`).toEqual(
        REFUSED,
      );
    }
  });

  it("a pool uid is refused the API, the pages and a run slot's port on the container's own bridge address", async () => {
    // The API and pages listen on 0.0.0.0 in the container. The slot and ephemeral rules match
    // loopback addresses only (review m8), so the bridge address is refused even for those ports.
    // (4421-4423 are matched on the loopback interface alone; the proxies bind 127.0.0.1.)
    const own = (await lookup("workspace", { family: 4 })).address;
    for (const port of [4420, 4430, slot.port])
      expect(await probes.connectAs(A, own, port, MS), `${own}:${port}`).toEqual(REFUSED);
  });

  it("a pool uid is refused the live database service", async () => {
    expect(await probes.connectAs(A, dbAddress, 5432, MS)).toEqual(REFUSED);
  });

  it("a pool uid is refused the internet", async () => {
    // Literal addresses: no DNS involved. The refusal is local, so it says nothing about whether
    // this machine has internet at all.
    for (const [host, port] of [
      ["1.1.1.1", 443],
      ["8.8.8.8", 53],
      ["93.184.215.14", 80],
    ] as const)
      expect(await probes.connectAs(A, host, port, MS), `${host}:${port}`).toEqual(REFUSED);
  });

  it("a pool uid gets no DNS over UDP: a name lookup fails", async () => {
    // Docker's resolver for the stack's network (127.0.0.11) is how the service user finds `db`.
    const r = await as(A, "/usr/bin/getent", ["hosts", "db"]);
    expect(r.ok).toBe(false);
  });

  it("a pool uid and a sandbox uid are refused Docker's DNS resolver over TCP (127.0.0.11:53)", async () => {
    // Found by this suite (W6): Docker DNATs 127.0.0.11:53 to 127.0.0.11:<a random ephemeral
    // port> in its nat output chain, which runs before polvo's filter, so the ephemeral rule let a
    // pool uid resolve internet names over TCP. polvo.nft now rejects any loopback connection that
    // destination NAT rewrote (`ct status dnat`), before the port rules.
    for (const who of [A, UNTRUSTED])
      expect(await probes.connectAs(who, "127.0.0.11", 53, MS), `uid ${who.uid}`).toEqual(REFUSED);
    // And a real lookup over TCP (glibc's use-vc) fails, whichever port Docker picked.
    const r = await shAs(
      A,
      'RES_OPTIONS="use-vc attempts:1 timeout:2" exec getent ahosts "$1"',
      "db",
    );
    expect(r.ok).toBe(false);
  });

  it("the control: the service user still reaches Docker's resolver over TCP", async () => {
    expect(await probes.connectSelf("127.0.0.11", 53, MS)).toEqual(CONNECTED);
  });

  it("a sandbox slot's uid reaches the egress proxy and nothing else", async () => {
    expect(await probes.connectAs(UNTRUSTED, "127.0.0.1", 4422, MS)).toEqual(CONNECTED);
    for (const port of [4421, 4423, testPgPort(), slot.port, ephemeral.port, 4420])
      expect(await probes.connectAs(UNTRUSTED, "127.0.0.1", port, MS), `127.0.0.1:${port}`).toEqual(
        REFUSED,
      );
    expect(await probes.connectAs(UNTRUSTED, "1.1.1.1", 443, MS)).toEqual(REFUSED);
  });

  it('the refusal reads as "No route to host" in the run\'s own shell', async () => {
    const r = await as(A, "/bin/bash", ["-c", "exec 3<>/dev/tcp/127.0.0.1/4420"]);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(/No route to host/);
  });

  it("neither the service user nor a pool uid can read or change the firewall", async () => {
    const nft = "/usr/sbin/nft";
    for (const who of [null, A] as const) {
      for (const args of [
        ["list", "ruleset"],
        ["flush", "table", "inet", "polvo"],
        ["add", "rule", "inet", "polvo", "harness_out", "accept"],
        ["delete", "table", "inet", "polvo"],
      ]) {
        // The service user runs it as itself, with the API's capabilities (no drop).
        const r = who
          ? await as(who, nft, args)
          : await execCapture(nft, args, { env: { PATH: "/usr/bin:/bin" } });
        expect(r.ok, `${who ? `uid ${who.uid}` : "polvo"}: nft ${args.join(" ")}`).toBe(false);
        expect(r.stderr).toMatch(/Operation not permitted/);
      }
    }
    // And the wall still stands after the attempts.
    expect(await probes.connectAs(A, "127.0.0.1", 4420, MS)).toEqual(REFUSED);
  });

  it("the control for the rule itself: a uid outside the pool is not filtered", async () => {
    // Proves the refusals above are the per-uid rule's doing and not something else in the way.
    expect(await probes.connectAs(OUTSIDE_POOL, "127.0.0.1", 4420, MS)).toEqual(CONNECTED);
  });
});
