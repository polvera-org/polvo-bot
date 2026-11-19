// The boot self-test (design 9.3, W3) against the real walls: it passes here, and each of its
// three lines fails when the wall it checks is missing. The walls cannot be taken down inside the
// running container (nothing in it holds NET_ADMIN, by design), so each failure is arranged for
// the probe alone: a privilege drop that keeps the capabilities (a setpriv wrapper without the
// cap flags), a uid the firewall has no rule for, an egress port nothing listens on. A container
// started without the firewall is the entrypoint's to refuse: scripts/test-isolation.mjs checks it.
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_ENGINE_CONFIG } from "../../src/core/context.js";
import { createIsolationSelfTest, isolationProven } from "../../src/isolation/index.js";
import type { IsolationSelfTestOptions } from "../../src/isolation/index.js";
import { A, IN_CONTAINER, OUTSIDE_POOL } from "./support.js";

const CONFIG = {
  isolation: "users" as const,
  workspaceContainer: true,
  maxRuns: Number(process.env.POLVO_MAX_RUNS ?? DEFAULT_ENGINE_CONFIG.maxRuns),
  testPgUrl: process.env.POLVO_TEST_PG_URL ?? null,
};

const selfTest = (o: Partial<IsolationSelfTestOptions> = {}) =>
  createIsolationSelfTest({ config: CONFIG, probeAs: A, egressPort: 4422, ...o });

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
    const t = selfTest();
    const r = await t.run();
    expect(r.lines.map((l) => [l.id, l.ok, l.reason])).toEqual([
      ["child-caps", true, expect.any(String)],
      ["loopback-refused", true, expect.stringMatching(/EHOSTUNREACH/)],
      ["dns-refused", true, expect.stringMatching(/127\.0\.0\.11:53 \(EHOSTUNREACH\)/)],
      ["egress-reachable", true, expect.any(String)],
    ]);
    expect(r.status).toBe("passed");
    expect(isolationProven(CONFIG, t)).toBe(true);
  });

  it("fails the capability line when the drop leaves the capabilities", async () => {
    const t = selfTest({ probeOptions: { setprivBin: keepCaps } });
    const r = await t.run();
    expect(lineOf(r, "child-caps")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/still holds capabilities/),
    });
    expect(r.status).toBe("failed");
    expect(isolationProven(CONFIG, t)).toBe(false);
  });

  it("fails the loopback and DNS lines for a uid the firewall does not filter", async () => {
    const t = selfTest({ probeAs: OUTSIDE_POOL });
    const r = await t.run();
    expect(lineOf(r, "loopback-refused")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/the firewall is not filtering this uid/),
    });
    expect(lineOf(r, "dns-refused")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/connected to the resolver 127\.0\.0\.11:53/),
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
