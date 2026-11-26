// The npm-package recipe (ACP design 6.1) against a fake `npm`: a shell script that records how it
// was run, refuses anything but `ci --ignore-scripts` with the committed manifest and lockfile in
// its folder, and writes `node_modules/<package>` the way npm would. No network, no real npm.
// Also the installer's `verify` (instead of `--version`) and `idsOf`.
import {
  chmod,
  lstat,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createMemoryLogger } from "@polvo/kernel/testing";
import { beforeEach, describe, expect, it } from "vitest";

import { createHarnessInstaller, hostArch, npmRecipe } from "../../src/harness-install/index.js";
import type { HarnessRecipe, NpmPin } from "../../src/harness-install/index.js";

const arch = hostArch() ?? "x64";
const PKG = "@acme/agent-acp";
const pin = (version: string, over: Partial<NpmPin> = {}): NpmPin => ({
  id: "agent-acp",
  plugin: "agent",
  name: "Agent ACP adapter",
  package: PKG,
  version,
  entry: "dist/index.js",
  sizeMb: 10,
  manifest: JSON.stringify({ name: "pin", private: true, dependencies: { [PKG]: version } }),
  lockfile: JSON.stringify({ name: "pin", lockfileVersion: 3, packages: {} }),
  ...over,
});

let root = "";
let bin = "";
let record = "";
beforeEach(async () => {
  const t = await mkdtemp(path.join(tmpdir(), "polvo-npm-recipe-"));
  root = path.join(t, "root");
  bin = path.join(t, "npm");
  record = path.join(t, "record");
  return () => rm(t, { recursive: true, force: true });
});

/** A fake `npm`. `body` runs once the argv and folder checks have passed. */
async function fakeNpm(body: string): Promise<void> {
  await writeFile(
    bin,
    `#!/bin/sh
{ echo "argv:$*"; echo "cwd:$(pwd)"; echo "home:$HOME"; echo "cache:$npm_config_cache"; echo "path:$PATH"; } >"${record}"
case " $* " in *" ci "*) ;; *) echo "not ci" >&2; exit 64 ;; esac
case " $* " in *" --ignore-scripts "*) ;; *) echo "scripts not ignored" >&2; exit 65 ;; esac
[ -f package.json ] && [ -f package-lock.json ] || { echo "no manifest" >&2; exit 66; }
${body}
`,
  );
  await chmod(bin, 0o755);
}

/** What npm leaves: the package at `version`, its entry, a world-writable file and a .bin link. */
const writes = (version: string) => `
mkdir -p node_modules/${PKG}/dist node_modules/.bin
printf '{"name":"${PKG}","version":"${version}"}' >node_modules/${PKG}/package.json
printf 'console.log(1)\\n' >node_modules/${PKG}/dist/index.js
printf 'x' >node_modules/${PKG}/loose && chmod 666 node_modules/${PKG}/loose
ln -s ../${PKG}/dist/index.js node_modules/.bin/agent-acp
`;

const installerFor = (recipes: HarnessRecipe[], exec?: () => never) =>
  createHarnessInstaller({
    root,
    managed: true,
    recipes,
    log: createMemoryLogger(),
    arch,
    ...(exec ? { ops: { exec } } : {}),
  });

async function installed(i: ReturnType<typeof installerFor>, id: string) {
  await i.install(id);
  await i.settled(id);
  return (await i.status(id))!;
}

const mode = async (p: string) => (await stat(p)).mode & 0o777;

describe("npm recipe", () => {
  it("installs the pinned package with npm ci --ignore-scripts, at the layout, writable by no one else", async () => {
    await fakeNpm(writes("1.2.3"));
    const recipe = npmRecipe(pin("1.2.3"), { npm: bin, registry: "https://registry.example/" });
    // `verify` replaces `--version`: the installer's runner must never be called.
    const i = installerFor([recipe], () => {
      throw new Error("--version was run");
    });
    const s = await installed(i, "agent-acp");
    expect(s).toMatchObject({ installed: "1.2.3", state: "idle", error: null });
    const v = path.join(root, "agent-acp", "1.2.3");
    expect(await readlink(path.join(root, "agent-acp", "current"))).toBe("1.2.3");
    expect(s.bin).toBe(
      path.join(root, "agent-acp", "current", "node_modules", PKG, "dist/index.js"),
    );
    expect(i.binPath("agent-acp")).toBe(s.bin);
    expect(await readFile(s.bin, "utf8")).toBe("console.log(1)\n");

    const rec = await readFile(record, "utf8");
    expect(rec).toContain(
      "argv:ci --ignore-scripts --omit=dev --no-audit --no-fund --registry https://registry.example/",
    );
    // Runs in the version's stage, HOME and cache in the stage's scratch folder: nothing of the host.
    const [cwd, home, cache, p] = ["cwd", "home", "cache", "path"].map(
      (k) => new RegExp(`^${k}:(.*)$`, "m").exec(rec)![1]!,
    );
    expect(path.basename(cwd!)).toBe("pkg");
    expect(path.basename(home!)).toBe("work");
    expect(path.dirname(cwd!)).toBe(path.dirname(home!));
    expect(cache).toBe(path.join(home!, "cache"));
    expect(p).toBe("/usr/local/bin:/usr/bin:/bin");

    expect(JSON.parse(await readFile(path.join(v, "package.json"), "utf8"))).toMatchObject({
      dependencies: { [PKG]: "1.2.3" },
    });
    expect(await mode(path.join(v, "package.json"))).toBe(0o644);
    expect(await mode(path.join(v, "package-lock.json"))).toBe(0o644);
    expect(await mode(v)).toBe(0o755);
    expect(await mode(path.join(v, "node_modules", PKG, "dist"))).toBe(0o755);
    expect(await mode(path.join(v, "node_modules", PKG, "dist/index.js"))).toBe(0o644);
    expect(await mode(path.join(v, "node_modules", PKG, "loose"))).toBe(0o644);
    expect((await lstat(path.join(v, "node_modules/.bin/agent-acp"))).isSymbolicLink()).toBe(true);
    expect((await readdir(path.join(root, "agent-acp"))).filter((e) => e.startsWith("."))).toEqual(
      [],
    );
  });

  it("omitOptional adds --omit=optional", async () => {
    await fakeNpm(writes("1.2.4"));
    const recipe = npmRecipe(pin("1.2.4", { omitOptional: true }), {
      npm: bin,
      registry: "https://registry.example/",
    });
    await installed(installerFor([recipe]), "agent-acp");
    expect(await readFile(record, "utf8")).toContain(
      "argv:ci --ignore-scripts --omit=dev --omit=optional --no-audit --no-fund --registry https://registry.example/",
    );
  });

  it("another version than the pin is an integrity failure; the previous stays current", async () => {
    await fakeNpm(writes("1.2.3"));
    const log = createMemoryLogger();
    const mk = (v: string) =>
      createHarnessInstaller({
        root,
        managed: true,
        recipes: [npmRecipe(pin(v), { npm: bin })],
        log,
        arch,
      });
    expect((await installed(mk("1.2.3"), "agent-acp")).installed).toBe("1.2.3");
    const s = await installed(mk("1.2.4"), "agent-acp");
    expect(s).toMatchObject({ installed: "1.2.3", state: "failed" });
    expect(s.error).toMatch(/installed @acme\/agent-acp 1\.2\.3, not the pinned 1\.2\.4/);
    expect(JSON.stringify(log.entries)).toMatch(/"kind":"integrity"/);
    expect(await readdir(path.join(root, "agent-acp"))).not.toContain("1.2.4");
  });

  it("npm's EINTEGRITY is an integrity failure", async () => {
    await fakeNpm(`echo "npm error code EINTEGRITY" >&2; exit 1`);
    const s = await installed(installerFor([npmRecipe(pin("1.2.3"), { npm: bin })]), "agent-acp");
    expect(s).toMatchObject({ installed: null, state: "failed" });
    expect(s.error).toMatch(/does not match the checksum in its pinned lockfile/);
  });

  it("a non-zero exit fails with npm's last line, nothing installed", async () => {
    await fakeNpm(`echo "npm error 500 Internal Server Error" >&2; exit 1`);
    const s = await installed(installerFor([npmRecipe(pin("1.2.3"), { npm: bin })]), "agent-acp");
    expect(s).toMatchObject({ installed: null, state: "failed" });
    expect(s.error).toMatch(/npm could not install Agent ACP adapter \(npm error 500/);
    expect(await readdir(path.join(root, "agent-acp"))).toEqual([]);
  });

  it("an unreachable registry and a full disk say so", async () => {
    await fakeNpm(`echo "npm error code ENOTFOUND" >&2; exit 1`);
    const r = npmRecipe(pin("1.2.3"), { npm: bin });
    expect((await installed(installerFor([r]), "agent-acp")).error).toMatch(/Could not reach/);
    await fakeNpm(`echo "npm error code ENOSPC" >&2; exit 1`);
    expect((await installed(installerFor([r]), "agent-acp")).error).toMatch(
      /disk is full\. Agent ACP adapter needs about 10 MB/,
    );
  });

  it("no npm on the server says so", async () => {
    const r = npmRecipe(pin("1.2.3"), { npm: path.join(root, "no-such-npm") });
    expect((await installed(installerFor([r]), "agent-acp")).error).toMatch(
      /npm is not installed on this server/,
    );
  });

  it("a missing entry file fails the check", async () => {
    await fakeNpm(writes("1.2.3"));
    const r = npmRecipe(pin("1.2.3", { entry: "dist/missing.js" }), { npm: bin });
    const s = await installed(installerFor([r]), "agent-acp");
    expect(s).toMatchObject({ installed: null, state: "failed" });
    expect(s.error).toMatch(/did not pass its check/);
  });
});

describe("installer: verify and idsOf", () => {
  const plain = (id: string, over: Partial<HarnessRecipe> = {}): HarnessRecipe => ({
    id,
    name: id,
    version: "1.0.0",
    bin: "f",
    sizeMb: 1,
    versionMatches: () => true,
    fetch: (dir) => writeFile(path.join(dir, "f"), "x"),
    ...over,
  });

  it("a recipe's verify replaces --version, and its false installs nothing", async () => {
    const seen: string[] = [];
    const r = plain("v", {
      verify: (dir) => {
        seen.push(path.basename(dir));
        return Promise.resolve(false);
      },
    });
    const s = await installed(
      installerFor([r], () => {
        throw new Error("--version was run");
      }),
      "v",
    );
    expect(seen).toEqual(["pkg"]);
    expect(s).toMatchObject({ installed: null, state: "failed" });
    expect(s.error).toMatch(/did not pass its check/);
  });

  it("idsOf: a plugin owns its own id and every recipe naming it, in order", () => {
    const i = installerFor([
      plain("claude"),
      npmRecipe(pin("1.0.0", { id: "claude-acp", plugin: "claude" })),
      npmRecipe(pin("1.0.0", { id: "codex", plugin: undefined })),
    ]);
    expect(i.idsOf("claude")).toEqual(["claude", "claude-acp"]);
    expect(i.idsOf("codex")).toEqual(["codex"]);
    expect(i.idsOf("claude-acp")).toEqual([]);
    expect(i.idsOf("cursor")).toEqual([]);
  });
});
