// The boot self-test (design 9.3, W3) against the real walls: it passes here, every line, and the
// lines fail when the wall they check is missing. The walls cannot be taken down inside the
// running container (nothing in it holds NET_ADMIN, by design), so each failure is arranged for
// the probe alone: a privilege drop that keeps the capabilities (a setpriv wrapper without the
// cap flags), a uid the firewall has no rule for, an egress port nothing listens on. A container
// started without the firewall is the entrypoint's to refuse: scripts/test-isolation.mjs checks it.
// The lines' fail-closed logic for every other way a wall can be missing is in boot-self-test.test.ts.
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createLocalLauncher } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_ENGINE_CONFIG } from "../../src/core/context.js";
import {
  ISOLATION_CHECK_IDS,
  SELF_TEST_NOT_PASSED_REASON,
  createIsolationSelfTest,
  isolationProof,
} from "../../src/isolation/index.js";
import type { IsolationSelfTestOptions } from "../../src/isolation/index.js";
import { isolationProven } from "../../src/isolation/self-test.js";
import { A, DATA, IN_CONTAINER, LAST, OUTSIDE_POOL, UNTRUSTED } from "./support.js";

const CONFIG = {
  isolation: "users" as const,
  workspaceContainer: true,
  maxRuns: Number(process.env.POLVO_MAX_RUNS ?? DEFAULT_ENGINE_CONFIG.maxRuns),
  testPgUrl: process.env.POLVO_TEST_PG_URL ?? null,
};

const selfTest = (o: Partial<IsolationSelfTestOptions> = {}) =>
  createIsolationSelfTest({
    config: CONFIG,
    probeAs: A,
    lastPoolAs: LAST,
    sandboxAs: UNTRUSTED,
    egressPort: 4422,
    // The running API's socket for sandbox steps: the sandbox line also runs a step's network.
    egressSocket: path.join(DATA, "untrusted", "egress.sock"),
    ...o,
  });

const lineOf = (r: Awaited<ReturnType<ReturnType<typeof selfTest>["run"]>>, id: string) =>
  r.lines.find((l) => l.id === id)!;

describe.skipIf(!IN_CONTAINER)("isolation: the boot self-test against the real walls", () => {
  let dir: string;
  let keepCaps: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "polvo-isolation-selftest-"));
    // setpriv as the kernel calls it, minus the three flags that empty the capability sets.
    keepCaps = path.join(dir, "setpriv-keeps-caps");
    await writeFile(
      keepCaps,
      '#!/bin/bash\nargs=()\nfor a in "$@"; do case $a in --inh-caps=*|--ambient-caps=*|--bounding-set=*) ;; *) args+=("$a") ;; esac; done\nexec /usr/bin/setpriv "${args[@]}"\n',
    );
    await chmod(keepCaps, 0o755);
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("passes, every line, as the first pool uid", async () => {
    // Room for a loaded runner: every probe here must pass. The sandbox line (a node started as
    // the slot uid in its own namespace, then the relay to the running API's egress proxy) once
    // failed on GitHub CI, with no reason kept; a probe past the 3 s default is the likely cause.
    // A wall still answers at once. A failing line now prints its reason.
    const t = selfTest({ connectTimeoutMs: 10_000 });
    const r = await t.run();
    const failed = r.lines.filter((l) => !l.ok).map((l) => `${l.id}: ${l.reason}`);
    expect(
      r.lines.map((l) => [l.id, l.ok]),
      failed.join("\n"),
    ).toEqual(ISOLATION_CHECK_IDS.map((id) => [id, true]));
    expect(lineOf(r, "loopback-refused").reason).toMatch(
      new RegExp(`uid ${A.uid} \\(EHOSTUNREACH\\), uid ${LAST.uid} \\(EHOSTUNREACH\\)`),
    );
    expect(lineOf(r, "loopback-others-refused").reason).toMatch(
      /127\.0\.0\.2:\d+ \(EHOSTUNREACH\), 127\.0\.0\.11:\d+ \(EHOSTUNREACH\)/,
    );
    // Port 53 and the resolver's real ports (B1), TCP and UDP.
    const dns = lineOf(r, "dns-refused").reason;
    expect(dns).toMatch(/TCP 127\.0\.0\.11:53 \(EHOSTUNREACH\)/);
    expect(dns).toMatch(/TCP 127\.0\.0\.11:(?!53 )\d+ \(EHOSTUNREACH\)/);
    expect(dns).toMatch(/UDP 127\.0\.0\.11:53 \(EPERM\)/);
    expect(dns).toMatch(/UDP 127\.0\.0\.11:(?!53 )\d+ \(EPERM\)/);
    expect(lineOf(r, "userns-refused").reason).toMatch(/unshare failed: Operation not permitted/);
    expect(lineOf(r, "sandbox-refused").reason).toMatch(/Sandbox uid \d+ was refused/);
    // A runner with tunnel modules loaded adds the kernel's fallback devices to every namespace
    // (#337): down and address-less, they pass, and the line names them.
    expect(lineOf(r, "sandbox-refused").reason).toMatch(
      /sees lo only(?: \(and the kernel's fallback devices [\w, ]+, down and without an address\))?, reaches itself, is refused 127\.0\.0\.1:4420, .*1\.1\.1\.1:443, reaches the egress proxy through its relay, and cannot create a user namespace/,
    );
    expect(r.status).toBe("passed");
    expect(isolationProven(CONFIG, t)).toBe(true);
    // What the gates read: the launcher's isolation capability, proven by this pass.
    expect(isolationProof(CONFIG, t).isolation).toEqual({ ok: true, reason: null });
  });

  it("fails the capability line when the drop leaves the capabilities", async () => {
    const t = selfTest({ probeOptions: { launcher: createLocalLauncher({ bins: { setpriv: keepCaps } }) } });
    const r = await t.run();
    expect(lineOf(r, "child-caps")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/still holds capabilities/),
    });
    expect(r.status).toBe("failed");
    expect(isolationProven(CONFIG, t)).toBe(false);
    expect(isolationProof(CONFIG, t).isolation).toEqual({ ok: false, reason: SELF_TEST_NOT_PASSED_REASON });
  });

  it("fails the network lines for a uid the firewall does not filter", async () => {
    const t = selfTest({ probeAs: OUTSIDE_POOL, lastPoolAs: null, sandboxAs: OUTSIDE_POOL });
    const r = await t.run();
    expect(lineOf(r, "loopback-refused")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/the firewall is not filtering this uid/),
    });
    expect(lineOf(r, "loopback-others-refused")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/connected to 127\.0\.0\.2:\d+/),
    });
    expect(lineOf(r, "dns-refused")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/connected to the resolver 127\.0\.0\.11:53 over TCP/),
    });
    expect(lineOf(r, "gateway-refused").ok).toBe(false);
    expect(lineOf(r, "sandbox-refused").ok).toBe(false);
    expect(isolationProven(CONFIG, t)).toBe(false);
  });

  it("fails the sandbox line when the step's relay leads nowhere", async () => {
    const t = selfTest({ egressSocket: path.join(dir, "no-such.sock") });
    const r = await t.run();
    expect(lineOf(r, "sandbox-refused")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/did not reach the egress proxy through its relay/),
    });
    expect(isolationProven(CONFIG, t)).toBe(false);
  });

  it("fails the egress line when nothing answers on the egress port", async () => {
    // The last port of run slot 0: the firewall lets a pool uid through, and nothing listens.
    const t = selfTest({ egressPort: 20098 });
    const r = await t.run();
    expect(lineOf(r, "egress-reachable")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/ECONNREFUSED/),
    });
    expect(isolationProven(CONFIG, t)).toBe(false);
  });

  it("is not applicable, and never a pass, outside the container's marker", async () => {
    const t = createIsolationSelfTest({
      config: { ...CONFIG, workspaceContainer: false },
      probeAs: A,
      egressPort: 4422,
    });
    expect((await t.run()).status).toBe("not_applicable");
    expect(isolationProven({ ...CONFIG, workspaceContainer: false }, t)).toBe(false);
  });
});
