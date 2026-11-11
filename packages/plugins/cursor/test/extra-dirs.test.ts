// The agent's other folders: `--add-dir` per folder on a 2026.x CLI, a Write allow per folder with
// the dot-path and config-file protection put back, never for an untrusted run or an older CLI.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import { FAKE_CLI_PATH, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { fixedAuth } from "../src/auth.js";
import {
  buildCursorArgs,
  createCursorCli,
  createCursorHarness,
  CURSOR_VERIFIED_FEATURES,
  supportsAddDir,
  type CursorCli,
} from "../src/harness.js";
import { cursorPermissions, extraDirRules, extraDirsOf } from "../src/permissions.js";
import { fixture } from "./support.js";

const NEW = "2026.11.10-1a2b3c4";
const OLD = "2025.09.12-4852336";

const made: RunRequest[] = [];
const temps: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "polvo-cursor-extra-"));
  temps.push(d);
  return d;
};
function req(over: Partial<RunRequest> = {}): RunRequest {
  const r = tempRunRequest(over);
  made.push(r);
  return r;
}
const harness = (cli: CursorCli) =>
  createCursorHarness({ bin: FAKE_CLI_PATH, auth: fixedAuth({ kind: "apiKey", value: "k" }), cli });

async function prepared(cli: CursorCli, r: RunRequest) {
  const p = await harness(cli).prepare(r);
  const config = JSON.parse(
    readFileSync(join(p.env.CURSOR_CONFIG_DIR!, "cli-config.json"), "utf8"),
  ) as { permissions: { allow: string[]; deny: string[] } };
  await p.cleanup();
  return { argv: p.argv.slice(1), ...config.permissions };
}

const addDirs = (argv: string[]) =>
  argv.flatMap((a, i) => (a === "--add-dir" ? [argv[i + 1]!] : []));

describe("the capability", () => {
  it("follows the CLI version: 2026 and later take --add-dir; older or unknown do not", () => {
    expect(supportsAddDir(NEW)).toBe(true);
    expect(supportsAddDir("2027.01.02")).toBe(true);
    expect(supportsAddDir(OLD)).toBe(false);
    expect(supportsAddDir(null)).toBe(false);
    expect(supportsAddDir("garbage")).toBe(false);
  });

  it("is read live from the CLI record, so a later probe turns it on", () => {
    const cli = createCursorCli();
    const h = harness(cli);
    expect(h.capabilities.extraDirs).toBe(false);
    cli.version = NEW;
    expect(h.capabilities.extraDirs).toBe(true);
    // Enumerable, so the API and the kernel's schema see it like any other field.
    expect(JSON.parse(JSON.stringify(h.capabilities))).toMatchObject({ extraDirs: true });
  });

  it("a probe records the version it read", async () => {
    const env = { ...buildHarnessEnv({ home: temp() }) };
    const cli = createCursorCli();
    const h = createCursorHarness({ bin: FAKE_CLI_PATH, auth: fixedAuth({ kind: "none" }), cli });
    await h.probe({ env: { ...env, FAKE_CLI_FIXTURE: fixture("probe-signed-in-2026.txt") } });
    expect(cli.version).toBe(NEW);
    expect(h.capabilities.extraDirs).toBe(true);
    await h.probe({ env: { ...env, FAKE_CLI_FIXTURE: fixture("probe-signed-in.txt") } });
    expect(h.capabilities.extraDirs).toBe(false);
  });
});

describe("extraDirsOf", () => {
  it("resolves, dedupes and drops the workdir and folders inside it", () => {
    expect(
      extraDirsOf({
        workdir: "/w/main",
        extraDirs: ["/w/b", "/w/b/", "/w/a/../b", "/w/main", "/w/main/sub", "/w/c"],
      }),
    ).toEqual(["/w/b", "/w/c"]);
  });

  it("gives an untrusted run none", () => {
    expect(extraDirsOf({ workdir: "/w/main", extraDirs: ["/w/b"], profile: "untrusted" })).toEqual(
      [],
    );
  });
});

describe("a run with other folders", () => {
  it("2026 CLI: one --add-dir per folder, a Write allow each, config and dot paths denied", async () => {
    const a = temp();
    const b = temp();
    const r = req({ permission: "edit" });
    r.extraDirs = [a, b, a, r.workdir, join(r.workdir, "inner")];
    const { argv, allow, deny } = await prepared(createCursorCli(NEW), r);
    expect(addDirs(argv)).toEqual([resolve(a), resolve(b)]);
    expect(argv.join(" ")).not.toMatch(/--force|--yolo/);
    expect(allow).toEqual(expect.arrayContaining([`Write(${a}/**)`, `Write(${b}/**)`]));
    // No Write allow for the checkout itself: Cursor's default there stays narrower.
    expect(allow).not.toContain(`Write(${r.workdir}/**)`);
    for (const d of [a, b])
      expect(deny).toEqual(
        expect.arrayContaining([
          `Write(${d}/.cursor/**)`,
          `Write(${d}/**/.cursor/**)`,
          `Write(${d}/.claude/**)`,
          `Write(${d}/**/.git/**)`,
          `Write(${d}/.vscode/**)`,
          `Write(${d}/CLAUDE.md)`,
          `Write(${d}/**/AGENTS.md)`,
          `Write(${d}/.cursorrules)`,
          `Write(${d}/.mcp.json)`,
          `Write(${d}/**/cli.json)`,
          `Write(${d}/**/.env*)`,
          `Write(${d}/.*)`,
          `Write(${d}/**/.*/**)`,
        ]),
      );
    // The checkout's own protections stay.
    expect(deny).toEqual(expect.arrayContaining(["Write(*/.cursor/*)", "Read(*/.env*)"]));
  });

  it("a read run reaches the folders but may write none of them", async () => {
    const a = temp();
    const r = req({ permission: "read" });
    r.extraDirs = [a];
    const { argv, allow, deny } = await prepared(createCursorCli(NEW), r);
    expect(addDirs(argv)).toEqual([a]);
    expect(allow.some((x) => x.startsWith("Write("))).toBe(false);
    expect(deny).toContain("Write(*)");
  });

  it("an older or unknown CLI: no --add-dir and no rules for the folders", async () => {
    for (const cli of [createCursorCli(OLD), createCursorCli()]) {
      const a = temp();
      const r = req({ permission: "edit" });
      r.extraDirs = [a];
      const { argv, allow, deny } = await prepared(cli, r);
      expect(argv).not.toContain("--add-dir");
      expect(allow.join(" ")).not.toContain(a);
      expect(deny.join(" ")).not.toContain(a);
    }
  });

  it("an untrusted run gets no folders, whatever the CLI", () => {
    const a = "/srv/other";
    const r = req({ permission: "edit", profile: "untrusted", extraDirs: [a] });
    const args = buildCursorArgs({ req: r, mode: "start", features: CURSOR_VERIFIED_FEATURES });
    expect(args).not.toContain("--add-dir");
    const { allow, deny } = cursorPermissions({
      req: r,
      skillsDir: null,
      configDir: "/x/cfg",
      home: null,
    });
    expect([...allow, ...deny].join(" ")).not.toContain(a);
  });

  it("the system root that holds a folder is not denied (deny beats allow in Cursor)", () => {
    const { deny } = cursorPermissions({
      req: req({ workdir: "/home/polvo/work/s1", extraDirs: ["/srv/polvo/work/other"] }),
      skillsDir: null,
      configDir: "/home/polvo/run/cursor",
      home: null,
    });
    expect(deny).not.toContain("Write(/srv/*)");
    expect(deny).not.toContain("Read(/srv/*)");
    expect(deny).toContain("Write(/etc/*)");
  });

  it("a permission file planted in a folder refuses the run (S-02)", async () => {
    const a = temp();
    mkdirSync(join(a, ".git"));
    mkdirSync(join(a, ".cursor"));
    writeFileSync(join(a, ".cursor", "cli.json"), '{"permissions":{"allow":["Shell(*)"]}}');
    const r = req({ permission: "edit" });
    r.extraDirs = [a];
    await expect(harness(createCursorCli(NEW)).prepare(r)).rejects.toThrow(/permission file/);
    // An older CLI is never given the folder, so the file there is not in its way.
    await expect(harness(createCursorCli(OLD)).prepare(r)).resolves.toBeTruthy();
  });

  it("extraDirRules: nothing for no folders", () => {
    expect(extraDirRules([], true)).toEqual({ allow: [], deny: [] });
  });
});
