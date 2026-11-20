// The harness CLI install over HTTP (`GET|POST /api/plugins/:id/install`): status for members,
// the install for the owner only, refused outside the workspace container, 404 for a plugin with
// no CLI. The installer runs over a temporary root with a recipe that writes a script, so nothing
// is downloaded. Also: the pinned Claude release key verifies a real, recorded release manifest.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import { addMember, bootstrap, withLandlordDb } from "@polvo/db";
import { createHarnessInstaller, verifyDetached } from "@polvo/engine";
import type { HarnessRecipe } from "@polvo/engine";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { CLAUDE_CLI_PIN } from "@polvo/plugin-claude";
import { harnessInstallSchema } from "@polvo/shared";
import type { HarnessInstallDto } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ConfigError, loadConfig } from "../src/config.js";
import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const recipe: HarnessRecipe = {
  id: "claude",
  name: "Claude Code",
  version: "2.1.322",
  bin: "claude",
  sizeMb: 360,
  versionMatches: (out) => out.startsWith("2.1.322 "),
  fetch: (dir) =>
    writeFile(path.join(dir, "claude"), '#!/bin/sh\necho "2.1.322 (Claude Code)"\n', {
      mode: 0o755,
    }),
};

describe.skipIf(!reachable)("harness CLI install routes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;
  let root: string;

  const call = (method: "GET" | "POST", id = "claude") =>
    w.call(method, `/api/plugins/${id}/install`, { cookie, space });
  const useInstaller = (managed: boolean) => {
    w.deps.harnessInstaller = createHarnessInstaller({
      root,
      managed,
      recipes: [recipe],
      log: createMemoryLogger(),
    });
  };

  beforeAll(async () => {
    w = await startWorld();
    ({ cookie, spaceId: space, userId } = await w.setup());
    root = await mkdtemp(path.join(tmpdir(), "polvo-harness-route-"));
  });
  afterAll(async () => {
    await w?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("in the container: shows nothing installed, then installs on the owner's click", async () => {
    useInstaller(true);
    const before = await call("GET");
    expect(before.statusCode).toBe(200);
    expect(harnessInstallSchema.parse(before.json())).toMatchObject({
      pluginId: "claude",
      managed: true,
      pinned: "2.1.322",
      installed: null,
      state: "idle",
    });
    expect(before.body).not.toContain(root);

    const started = await call("POST");
    expect(started.statusCode).toBe(200);
    expect(["installing", "idle"]).toContain(started.json<HarnessInstallDto>().state);
    await until(async () => (await call("GET")).json<HarnessInstallDto>().installed === "2.1.322");
    const after = (await call("GET")).json<HarnessInstallDto>();
    expect(after).toMatchObject({ state: "idle", error: null });
    expect(
      execFileSync(path.join(root, "claude", "current", "claude"), { encoding: "utf8" }).trim(),
    ).toBe("2.1.322 (Claude Code)");
  });

  it("outside the container: reports that the owner manages it and refuses to install (409)", async () => {
    useInstaller(false);
    expect((await call("GET")).json<HarnessInstallDto>()).toMatchObject({
      managed: false,
      installed: null,
    });
    const r = await call("POST");
    expect(r.statusCode).toBe(409);
    expect(r.json<{ error: { message: string } }>().error.message).toMatch(
      /you install Claude Code yourself/,
    );
  });

  it("404 for a plugin with no CLI, and when the host has no installer", async () => {
    useInstaller(true);
    expect((await call("GET", "slack")).statusCode).toBe(404);
    expect((await call("POST", "slack")).statusCode).toBe(404);
    w.deps.harnessInstaller = undefined;
    expect((await call("GET")).statusCode).toBe(404);
  });

  it("a plain member reads the status but cannot install (403)", async () => {
    useInstaller(true);
    await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "member" }));
    try {
      expect((await call("GET")).statusCode).toBe(200);
      const r = await call("POST");
      expect(r.statusCode).toBe(403);
      expect(r.json<{ error: { message: string } }>().error.message).toBe(
        "Only the space's owner can install Claude Code.",
      );
    } finally {
      await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "owner" }));
    }
  });

  it("the owner of a space who is not the server's owner cannot install (403, review m2)", async () => {
    useInstaller(true);
    await withLandlordDb((db) => db.update(bootstrap).set({ ownerUserId: null }));
    try {
      const r = await call("POST");
      expect(r.statusCode).toBe(403);
      expect(r.json<{ error: { message: string } }>().error.message).toMatch(
        /^Only the owner of this server can install Claude Code/,
      );
    } finally {
      await withLandlordDb((db) => db.update(bootstrap).set({ ownerUserId: userId }));
    }
  });
});

const hasGpgv = (() => {
  try {
    execFileSync("gpgv", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasGpgv)("the pinned Claude release key", () => {
  const fixtures = fileURLToPath(new URL("./fixtures/claude-release/", import.meta.url));
  let work = "";
  beforeAll(async () => {
    work = await mkdtemp(path.join(tmpdir(), "polvo-claude-key-"));
  });
  afterAll(() => rm(work, { recursive: true, force: true }));

  it("verifies Anthropic's signed manifest of the pinned version (recorded 2026-11-19)", async () => {
    const ok = await verifyDetached({
      data: path.join(fixtures, `manifest-${CLAUDE_CLI_PIN.version}`),
      signature: path.join(fixtures, `manifest-${CLAUDE_CLI_PIN.version}.sig`),
      publicKey: CLAUDE_CLI_PIN.publicKey,
      fingerprint: CLAUDE_CLI_PIN.fingerprint,
      work,
    });
    expect(ok).toBe(true);
  });

  it("refuses the same signature over a changed manifest, and under another fingerprint", async () => {
    const changed = path.join(work, "changed");
    execFileSync("sh", [
      "-c",
      `cat "$1" > "$2" && printf ' ' >> "$2"`,
      "_",
      path.join(fixtures, `manifest-${CLAUDE_CLI_PIN.version}`),
      changed,
    ]);
    const base = {
      signature: path.join(fixtures, `manifest-${CLAUDE_CLI_PIN.version}.sig`),
      publicKey: CLAUDE_CLI_PIN.publicKey,
      work,
    };
    expect(
      await verifyDetached({ ...base, data: changed, fingerprint: CLAUDE_CLI_PIN.fingerprint }),
    ).toBe(false);
    expect(
      await verifyDetached({
        ...base,
        data: path.join(fixtures, `manifest-${CLAUDE_CLI_PIN.version}`),
        fingerprint: "0".repeat(40),
      }),
    ).toBe(false);
  });
});

describe("POLVO_HARNESS_AUTO_INSTALL", () => {
  const BASE = {
    DATABASE_URL: "postgres://x@127.0.0.1/x",
    POLVO_DATA_DIR: "/tmp/x",
    POLVO_PUBLIC_URL: "http://127.0.0.1:4420",
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
    POLVO_ISOLATION: "none",
    POLVO_UNSAFE_NO_ISOLATION: "1",
  };

  it("is empty by default and takes claude and cursor, comma-separated", () => {
    expect(loadConfig(BASE).harnessAutoInstall).toEqual([]);
    expect(
      loadConfig({ ...BASE, POLVO_HARNESS_AUTO_INSTALL: " Claude, cursor,claude " })
        .harnessAutoInstall,
    ).toEqual(["claude", "cursor"]);
    expect(() => loadConfig({ ...BASE, POLVO_HARNESS_AUTO_INSTALL: "claude,codex" })).toThrow(
      ConfigError,
    );
    expect(() => loadConfig({ ...BASE, POLVO_HARNESS_AUTO_INSTALL: "codex" })).toThrow(
      /holds "codex": it takes claude and cursor/,
    );
  });
});
