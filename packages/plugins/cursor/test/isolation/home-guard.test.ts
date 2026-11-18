// Cursor's HOME guard (`pathPresent`, `refuseHomeExec`) run as a real pool uid inside the workspace
// container (design 7.4). The space HOME is the run user's and 0700, so the host cannot look in it
// and the check runs as the run user through the kernel's privilege drop. Present, absent, and an
// answer that is neither (unreadable) must fail closed. Elsewhere this file skips; with
// POLVO_REQUIRE_ISOLATION=1 it fails instead (vitest.shared.ts).
import { randomBytes } from "node:crypto";
import { chown, mkdir, rm } from "node:fs/promises";
import path from "node:path";

import type { RunAs } from "@polvo/kernel";
import { execCapture } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PathUncheckedError, pathPresent, refuseHomeExec } from "../../src/permissions.js";
import { inWorkspaceOrFail } from "../../../../../vitest.shared.js";

const IN_CONTAINER = inWorkspaceOrFail();
const DATA = "/var/lib/polvo";
const first = Number(/^\s*(\d+)/.exec(process.env.POLVO_AGENT_POOL ?? "")?.[1] ?? 61001);
const A: RunAs = { uid: first, gid: first };
const B: RunAs = { uid: first + 1, gid: first + 1 };

/** A shell line as `who`, through the same privilege drop. Throws on failure. */
async function shAs(who: RunAs, script: string, ...args: string[]): Promise<void> {
  const r = await execCapture("/bin/sh", ["-c", script, "sh", ...args], {
    env: { PATH: "/usr/bin:/bin" },
    runAs: who,
    timeoutMs: 15_000,
  });
  if (!r.ok) throw new Error(`uid ${who.uid}: ${r.stderr.trim()}`);
}

/** A space HOME as the engine makes it (`Spaces.ensureHome`): 0700, owned by the run user. */
async function spaceHome(who: RunAs): Promise<string> {
  const home = path.join(DATA, "agent-home", randomBytes(16).toString("hex"));
  await mkdir(home, { mode: 0o700 });
  await chown(home, who.uid, who.gid);
  return home;
}

describe.skipIf(!IN_CONTAINER)("isolation: Cursor's HOME guard as a real run user", () => {
  let homeA: string;
  let homeB: string;

  beforeAll(async () => {
    homeA = await spaceHome(A);
    homeB = await spaceHome(B);
    await shAs(A, 'mkdir -p "$1/.cursor" && echo "{}" > "$1/.cursor/mcp.json"', homeA);
    await shAs(B, 'mkdir -m 0700 "$1/.cursor" && echo "{}" > "$1/.cursor/hooks.json"', homeB);
  });

  afterAll(async () => {
    // The HOMEs are the run users' (0700): emptied as each run user, then the folder by the host.
    for (const [who, home] of [
      [A, homeA],
      [B, homeB],
    ] as const) {
      if (!home) continue;
      await shAs(who, 'chmod -R u+rwX "$1" && rm -rf "$1"/.[!.]* "$1"/*', home).catch(
        () => undefined,
      );
      await rm(home, { recursive: true, force: true });
    }
  });

  it("finds a file that is there, as the run user", async () => {
    expect(await pathPresent(path.join(homeA, ".cursor", "mcp.json"), { runAs: A })).toBe(true);
  });

  it("finds a planted link, even one that points nowhere", async () => {
    await shAs(A, 'ln -s /nonexistent/x "$1/.cursor/hooks.json"', homeA);
    try {
      expect(await pathPresent(path.join(homeA, ".cursor", "hooks.json"), { runAs: A })).toBe(true);
    } finally {
      await shAs(A, 'rm -f "$1/.cursor/hooks.json"', homeA);
    }
  });

  it("says absent for a file that is not there", async () => {
    expect(await pathPresent(path.join(homeA, ".cursor", "hooks.json"), { runAs: A })).toBe(false);
    expect(await pathPresent(path.join(homeA, ".nothing", "mcp.json"), { runAs: A })).toBe(false);
  });

  it("fails closed when the run user cannot look (another space's HOME)", async () => {
    await expect(
      pathPresent(path.join(homeB, ".cursor", "hooks.json"), { runAs: A }),
    ).rejects.toBeInstanceOf(PathUncheckedError);
    await expect(
      pathPresent(path.join(homeB, ".cursor", "hooks.json"), { runAs: A }),
    ).rejects.toMatchObject({
      why: expect.stringMatching(/Permission denied/),
    });
  });

  it("fails closed when the run user made its own .cursor unreadable", async () => {
    await shAs(A, 'chmod 000 "$1/.cursor"', homeA);
    try {
      await expect(
        pathPresent(path.join(homeA, ".cursor", "mcp.json"), { runAs: A }),
      ).rejects.toBeInstanceOf(PathUncheckedError);
      await expect(refuseHomeExec([homeA], { runAs: A })).rejects.toThrow(
        /could not check whether/,
      );
    } finally {
      await shAs(A, 'chmod 700 "$1/.cursor"', homeA);
    }
  });

  it("fails closed for the host, which cannot look inside a run user's HOME", async () => {
    await expect(pathPresent(path.join(homeA, ".cursor", "mcp.json"))).rejects.toMatchObject({
      why: "EACCES",
    });
  });

  it("refuses a HOME holding mcp.json, and lets a clean one through", async () => {
    await expect(refuseHomeExec([homeA], { runAs: A })).rejects.toThrow(/mcp\.json/);
    await shAs(A, 'rm "$1/.cursor/mcp.json"', homeA);
    try {
      await expect(refuseHomeExec([homeA], { runAs: A })).resolves.toBeUndefined();
    } finally {
      await shAs(A, 'echo "{}" > "$1/.cursor/mcp.json"', homeA);
    }
  });
});
