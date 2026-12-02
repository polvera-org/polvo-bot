// `polvo verify` against the running API, inside the workspace container (design 9.3, W3): exit 0
// when every line passes, 1 when a line fails or the test does not apply, 2 when nothing answers.
// The command is the built one (`bin/polvo.mjs`), run as the service user like an operator would;
// the "a line fails" answer comes from the API's own ops socket, served here over a self-test
// whose egress line fails for real. Elsewhere this file skips; with POLVO_REQUIRE_ISOLATION=1 it
// fails instead (vitest.shared.ts).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ISOLATION_CHECK_IDS, createIsolationSelfTest } from "@polvo/engine";
import { execCapture } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createOpsSocket, opsSocketPath } from "../../src/ops/isolation.js";
import { inWorkspaceOrFail } from "../../../../vitest.shared.js";

const IN_CONTAINER = inWorkspaceOrFail();
const BIN = fileURLToPath(new URL("../../bin/polvo.mjs", import.meta.url));
const first = Number(/^\s*(\d+)/.exec(process.env.POLVO_AGENT_POOL ?? "")?.[1] ?? 61001);
const A = { uid: first, gid: first };

/**
 * `polvo verify` with exactly `env`. DATABASE_URL is set to a dummy so bin/polvo.mjs never reads
 * a `.env` next to it (verify does not use the database).
 */
function verify(env: Record<string, string>, runAs: { uid: number; gid: number } | null = null) {
  return execCapture(process.execPath, [BIN, "verify"], {
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      DATABASE_URL: "postgres://unused@127.0.0.1:1/unused",
      ...env,
    },
    runAs,
    timeoutMs: 90_000,
  });
}

const IN_WORKSPACE = {
  POLVO_DATA_DIR: "/var/lib/polvo",
  POLVO_WORKSPACE: "container",
  POLVO_ISOLATION: "users",
};

describe.skipIf(!IN_CONTAINER)("isolation: polvo verify against the running API", () => {
  let dir: string;
  let socket: ReturnType<typeof createOpsSocket> | null = null;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "polvo-isolation-verify-"));
  });

  afterAll(async () => {
    await socket?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("exits 0 and prints every line when the running API's walls hold", async () => {
    const r = await verify(IN_WORKSPACE);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Isolation self-test passed, as uid \d+/);
    // Every wall, and the harness folder polvo installs the CLIs into.
    expect(r.stdout.match(/^ {2}pass {2}/gm)).toHaveLength(ISOLATION_CHECK_IDS.length + 1);
    expect(r.stdout).toMatch(/^ {2}pass {2}Harness folder: \/opt\/polvo-harness is writable by this user/m);
  });

  it("exits 1 when the API answers with a failed line", async () => {
    // A second API-side socket in a folder of its own, over the real self-test with no egress proxy.
    const isolation = createIsolationSelfTest({
      config: {
        isolation: "users",
        workspaceContainer: true,
        maxRuns: 4,
        testPgUrl: process.env.POLVO_TEST_PG_URL ?? null,
      },
      probeAs: A,
      egressPort: null,
    });
    socket = createOpsSocket({
      socketPath: opsSocketPath(dir),
      isolation,
      log: { warn: () => undefined },
    });
    await socket.listen();
    const r = await verify({ ...IN_WORKSPACE, POLVO_DATA_DIR: dir });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/Isolation self-test FAILED/);
    expect(r.stderr).toMatch(
      /FAIL {2}A run user reaches the egress proxy: The egress proxy is not running/,
    );
    // Every other line still ran, and passed, against the real walls; so did the harness folder's.
    expect(r.stderr.match(/^ {2}pass {2}/gm)).toHaveLength(ISOLATION_CHECK_IDS.length);
  });

  it("asks the running API from a shell without the entrypoint's marker, as `docker compose exec` runs it", async () => {
    // The container's environment, not the API's: POLVO_WORKSPACE is the API's alone (review m2).
    const r = await verify({ POLVO_DATA_DIR: "/var/lib/polvo", POLVO_ISOLATION: "users" });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Isolation self-test passed/);
  });

  it("exits 1 where the test does not apply (no socket, not started by the workspace entrypoint)", async () => {
    const r = await verify({ POLVO_DATA_DIR: path.join(dir, "nobody"), POLVO_ISOLATION: "users" });
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/not applicable/);
  });

  it("exits 2 when no API answers", async () => {
    const r = await verify({ ...IN_WORKSPACE, POLVO_DATA_DIR: path.join(dir, "nobody") });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/The API is not running/);
  });

  it("does not let a run user ask the API (the ops folder is the service user's alone)", async () => {
    const r = await verify(IN_WORKSPACE, A);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/No access to \/var\/lib\/polvo\/ops\/api\.sock/);
  });
});
