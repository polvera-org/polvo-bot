// The harness CLI install root, for real (design amendment 1; spike S6 item 4): `/opt/polvo-harness`
// (the `harness` volume) belongs to polvo and a pool uid can write nothing in it; a CLI the
// product's installer puts there runs as a pool uid, which can neither change it nor point
// `current` elsewhere. The CLI is a script the test's recipe writes, so nothing is downloaded.
// A real Claude Code install, when there is one, is checked the same way.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { createMemoryLogger } from "@polvo/kernel/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createHarnessInstaller, HARNESS_ROOT } from "../../src/harness-install/index.js";
import type { HarnessRecipe } from "../../src/harness-install/index.js";
import { killUidProcesses, uidHasProcesses } from "../../src/sandbox/index.js";
import { A, CHECK, DENIED, IN_CONTAINER, as, exists, shAs } from "./support.js";

const recipe: HarnessRecipe = {
  id: "fake",
  name: "Fake CLI",
  version: "1.0.0",
  bin: "fake",
  sizeMb: 1,
  versionMatches: (out) => out.trim() === "1.0.0 (fake)",
  fetch: async (dir) => {
    // Like a real CLI's first start, in the check: it writes a tree (and a link) into its HOME and
    // leaves a process behind. Run by a pool uid below it only prints the version.
    await writeFile(
      path.join(dir, "fake"),
      [
        "#!/bin/sh",
        // Only the installer's check sets TMPDIR to the HOME.
        'if [ -n "${TMPDIR:-}" ] && [ "$TMPDIR" = "$HOME" ]; then',
        '  mkdir -p "$HOME/.cfg/deep" && echo x >"$HOME/.cfg/deep/f" && ln -s / "$HOME/root-link"',
        "  (sleep 300 >/dev/null 2>&1 &)",
        "fi",
        'echo "1.0.0 (fake)"',
        "",
      ].join("\n"),
      { mode: 0o700 },
    );
    await mkdir(path.join(dir, "lib"));
    await writeFile(path.join(dir, "lib", "data.js"), "// data\n", { mode: 0o600 });
  },
};

describe.skipIf(!IN_CONTAINER)("isolation: the harness CLI install root against a pool uid", () => {
  // A root of its own under the real one, made like the image makes the real one (0755, polvo).
  const root = path.join(HARNESS_ROOT, `.isolation-${randomBytes(6).toString("hex")}`);
  const version = path.join(root, "fake", "1.0.0");
  const bin = path.join(root, "fake", "current", "fake");

  beforeAll(async () => {
    await mkdir(root);
    await chmod(root, 0o755);
    const installer = createHarnessInstaller({
      root,
      managed: true,
      recipes: [recipe],
      log: createMemoryLogger(),
      // The installer's own `--version` check runs as the reserved check uid, as the API configures
      // it (review M3), and kills that uid's processes before and after.
      versionAs: CHECK,
      stopUid: killUidProcesses,
    });
    await installer.install("fake");
    await installer.settled("fake");
    const s = await installer.status("fake");
    if (s?.installed !== "1.0.0")
      throw new Error(`the fake CLI did not install: ${s?.error ?? "?"}`);
  }, 60_000);

  afterAll(() => rm(root, { recursive: true, force: true }));

  it("/opt/polvo-harness belongs to polvo, 0755, and a pool uid cannot create anything in it", async () => {
    const st = await stat(HARNESS_ROOT);
    expect(st.uid).toBe(process.getuid!());
    expect(st.mode & 0o777).toBe(0o755);
    const r = await as(A, "/usr/bin/touch", [path.join(HARNESS_ROOT, "planted")]);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(DENIED);
    expect(await exists(path.join(HARNESS_ROOT, "planted"))).toBe(false);
  });

  it("the check ran as the check uid, which left no file and no process behind (review M3)", async () => {
    const parent = path.join(root, ".check");
    const st = await stat(parent);
    expect(st.uid).toBe(process.getuid!());
    expect(st.mode & 0o777).toBe(0o711);
    // Its HOME was emptied by the check uid and removed with rmdir: nothing is left.
    expect(await readdir(parent)).toEqual([]);
    expect(await uidHasProcesses(CHECK.uid)).toBe(false);
    // A pool uid cannot list the check's folder.
    const r = await as(A, "/bin/ls", [parent]);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(DENIED);
  });

  it("the check uid is not a pool uid and not the service user", () => {
    const pool = (process.env.POLVO_AGENT_POOL ?? "").split("-").map(Number);
    expect(CHECK.uid < pool[0]! || CHECK.uid > pool[1]!).toBe(true);
    expect(CHECK.uid).not.toBe(process.getuid!());
  });

  it("a pool uid runs the installed CLI through current", async () => {
    const r = await as(A, bin, ["--version"]);
    expect(r.error, r.stderr).toBeNull();
    expect(r.stdout.trim()).toBe("1.0.0 (fake)");
  });

  it.for([
    ["append to the binary", `echo x >> "$1/fake"`],
    ["delete the binary", `rm -f "$1/fake"`],
    ["create a file in the version folder", `touch "$1/planted"`],
    ["change a bundled file", `echo x >> "$1/lib/data.js"`],
    ["make a sibling version", `mkdir "$1/../2.0.0"`],
    ["point current elsewhere", `ln -sfn /tmp "$1/../current"`],
  ])("a pool uid cannot %s", async ([, script]) => {
    const r = await shAs(A, script!, version);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(DENIED);
    expect((await as(A, bin, ["--version"])).stdout.trim()).toBe("1.0.0 (fake)");
  });

  const claude = path.join(HARNESS_ROOT, "claude", "current", "claude");
  it("a real Claude Code install, when there is one, runs as a pool uid and is not writable by it", async ({
    skip,
  }) => {
    if (!(await exists(claude))) skip();
    const r = await as(A, claude, ["--version"]);
    expect(r.error, r.stderr).toBeNull();
    expect(r.stdout).toMatch(/\(Claude Code\)/);
    const w = await shAs(A, `echo x >> "$1"`, claude);
    expect(w.ok).toBe(false);
    expect(w.stderr).toMatch(DENIED);
  });
});
