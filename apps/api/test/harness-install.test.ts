// The harness CLI install over HTTP (`GET|POST /api/plugins/:id/install`): status for members,
// the install for the owner only, refused outside the workspace container, 404 for a plugin with
// no CLI. The installer runs over a temporary root with a recipe that writes a script, so nothing
// is downloaded. Also: the pinned Claude release key verifies a real, recorded release manifest.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import { addMember } from "@polvo/db";
import { updateRows } from "@polvo/db/testing";
import { createHarnessInstaller, verifyDetached } from "@polvo/engine";
import type { HarnessRecipe } from "@polvo/engine";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { CLAUDE_ACP_CLI_PIN, CLAUDE_CLI_PIN } from "@polvo/plugin-claude";
import { harnessInstallSchema } from "@polvo/shared";
import type { HarnessInstallDto } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Logger } from "pino";
import { autoInstallHarnesses } from "../src/compose/harness.js";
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

  it("a plugin with three parts: the missing ones are named, and Install does all", async () => {
    // As Claude Code's ACP adapter: owned by the plugin `claude`, checked without a `--version` run.
    const adapter: HarnessRecipe = {
      id: "claude-acp",
      plugin: "claude",
      name: "Claude Code ACP adapter",
      version: "0.1.0",
      bin: "index.js",
      sizeMb: 1,
      versionMatches: () => false,
      verify: () => Promise.resolve(true),
      fetch: (dir) => writeFile(path.join(dir, "index.js"), "// adapter\n", { mode: 0o755 }),
    };
    // As the CLI that adapter drives: its own pin and folder, the `cli` transport's left alone.
    const acpCli: HarnessRecipe = {
      ...recipe,
      id: "claude-acp-cli",
      plugin: "claude",
      name: "Claude Code for ACP",
      version: "2.1.332",
      versionMatches: (out) => out.startsWith("2.1.332 "),
      fetch: (dir) =>
        writeFile(path.join(dir, "claude"), '#!/bin/sh\necho "2.1.332 (Claude Code)"\n', { mode: 0o755 }),
    };
    w.deps.harnessInstaller = createHarnessInstaller({ root, managed: true, recipes: [recipe, adapter, acpCli], log: createMemoryLogger() });
    // The CLI is there from the test above; the `acp` parts are not: one quiet line names them.
    const before = harnessInstallSchema.parse((await call("GET")).json());
    expect(before).toMatchObject({ pluginId: "claude", name: "Claude Code", installed: "2.1.322", state: "idle" });
    expect(before.missing).toEqual(["Claude Code ACP adapter 0.1.0", "Claude Code for ACP 2.1.332"]);
    expect((await call("GET", "claude-acp")).statusCode).toBe(404);

    expect((await call("POST")).statusCode).toBe(200);
    const after = await until(async () => {
      const s = (await call("GET")).json<HarnessInstallDto>();
      return s.state === "idle" && !s.missing ? s : null;
    }, "both parts");
    expect(after).toMatchObject({ pluginId: "claude", name: "Claude Code", installed: "2.1.322", error: null });
    expect(w.deps.harnessInstaller.binPath("claude-acp")).toBe(path.join(root, "claude-acp", "current", "index.js"));
    expect(
      execFileSync(path.join(root, "claude-acp-cli", "current", "claude"), { encoding: "utf8" }).trim(),
    ).toBe("2.1.332 (Claude Code)");
    expect(execFileSync(path.join(root, "claude", "current", "claude"), { encoding: "utf8" }).trim()).toBe(
      "2.1.322 (Claude Code)",
    );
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
    await addMember({ spaceId: space, userId, role: "member" });
    try {
      expect((await call("GET")).statusCode).toBe(200);
      const r = await call("POST");
      expect(r.statusCode).toBe(403);
      expect(r.json<{ error: { message: string } }>().error.message).toBe(
        "Only the space's owner can install Claude Code.",
      );
    } finally {
      await addMember({ spaceId: space, userId, role: "owner" });
    }
  });

  it("the owner of a space who is not the server's owner cannot install (403, review m2)", async () => {
    useInstaller(true);
    await updateRows(null, "bootstrap", {}, { owner_user_id: null });
    try {
      const r = await call("POST");
      expect(r.statusCode).toBe(403);
      expect(r.json<{ error: { message: string } }>().error.message).toMatch(
        /^Only the owner of this server can install Claude Code/,
      );
    } finally {
      await updateRows(null, "bootstrap", {}, { owner_user_id: userId });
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

  // Both pins: the `cli` transport's CLI and the one the `acp` transport's adapter drives.
  it.each([CLAUDE_CLI_PIN, CLAUDE_ACP_CLI_PIN])(
    "verifies Anthropic's signed manifest of the pinned version $version",
    async (pin) => {
      const ok = await verifyDetached({
        data: path.join(fixtures, `manifest-${pin.version}`),
        signature: path.join(fixtures, `manifest-${pin.version}.sig`),
        publicKey: pin.publicKey,
        fingerprint: pin.fingerprint,
        work,
      });
      expect(ok).toBe(true);
    },
  );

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

  it("is empty by default and takes harness ids, comma-separated", () => {
    expect(loadConfig(BASE).harnessAutoInstall).toEqual([]);
    expect(
      loadConfig({ ...BASE, POLVO_HARNESS_AUTO_INSTALL: " Claude, cursor,claude,codex " })
        .harnessAutoInstall,
    ).toEqual(["claude", "cursor", "codex"]);
    // The shape is checked here; whether a recipe has the id is checked at start.
    expect(() => loadConfig({ ...BASE, POLVO_HARNESS_AUTO_INSTALL: "claude,code x" })).toThrow(
      ConfigError,
    );
    expect(() => loadConfig({ ...BASE, POLVO_HARNESS_AUTO_INSTALL: "../claude" })).toThrow(
      /holds "..\/claude": it takes harness ids/,
    );
  });

  it("installs the ids a recipe has, and warns about the others at start", async () => {
    const warned: unknown[][] = [];
    const installed: string[] = [];
    const log = { warn: (...a: unknown[]) => warned.push(a), info: () => {} } as unknown as Logger;
    autoInstallHarnesses(
      {
        ids: () => ["claude", "codex"],
        status: () => Promise.resolve({ managed: true, installed: null, pinned: "1" } as never),
        install: (id) => {
          installed.push(id);
          return Promise.resolve(null);
        },
      },
      ["codex", "nope"],
      log,
    );
    await until(() => installed.length === 1, "the install");
    expect(installed).toEqual(["codex"]);
    expect(warned).toEqual([
      [{ harness: "nope" }, "POLVO_HARNESS_AUTO_INSTALL names a harness with no install recipe; it is skipped"],
    ]);
  });
});
