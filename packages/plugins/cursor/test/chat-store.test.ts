// b-fix3 (live-b): with "Continue chats" on, the kept config dir (the chat store) lives in the
// engine's per-space state folder (`RunRequest.stateDir`), host-owned and shared with the run's
// group, not in the space HOME that the host cannot write in users mode. A run whose folder cannot
// be prepared still runs, in a chat that is not kept. The chowns cannot run as another user here,
// so they are recorded; the modes are real.
import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { collectRun, FAKE_CLI_PATH, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

const chowns = vi.hoisted(() => [] as { path: string; uid: number; gid: number }[]);
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    chown: (path: string, uid: number, gid: number) => {
      chowns.push({ path, uid, gid });
      return Promise.resolve();
    },
    open: async (...args: Parameters<typeof fs.open>) => {
      const fh = await fs.open(...args);
      const path = String(args[0]);
      fh.chown = (uid: number, gid: number) => {
        chowns.push({ path, uid, gid });
        return Promise.resolve();
      };
      return fh;
    },
  };
});

import { fixedAuth } from "../src/auth.js";
import { CHAT_NOT_KEPT, configDirFor, keepsChats, writeRunFiles } from "../src/files.js";
import { createCursorHarness } from "../src/harness.js";
import { cursorPermissions } from "../src/permissions.js";
import { judgeResumeCheck, summarizeCheckRun } from "../src/resume-check.js";
import { fixture, sessionOf } from "./support.js";

const made: RunRequest[] = [];
const temps: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((t) => {
    chmodSync(t, 0o700);
    rmSync(t, { recursive: true, force: true });
  });
});
beforeEach(() => void chowns.splice(0));

/** A temp folder in our own primary group: on macOS /tmp's `wheel` would drop the setgid bit. */
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "polvo-cursor-store-")));
  chownSync(d, process.getuid!(), process.getgid!());
  temps.push(d);
  return d;
};
function req(over: Partial<RunRequest> = {}): RunRequest {
  const r = tempRunRequest(over);
  made.push(r);
  return r;
}
const KEY16 = /^[0-9a-f]{16}$/;
const mode = (p: string) => statSync(p).mode & 0o7777;
const write = (r: RunRequest, persistentConfig = true) =>
  writeRunFiles(r, { persistentConfig, withSkills: false, config: () => ({ version: 1 }) });

describe("where the chat store is", () => {
  it("with a stateDir: <stateDir>/cursor/<sha256(workdir)[:16]>, one per checkout", () => {
    const stateDir = temp();
    const a = req({ stateDir });
    const dir = configDirFor(a, true);
    expect(dir.startsWith(join(stateDir, "cursor") + "/")).toBe(true);
    expect(dir.split("/").at(-1)).toMatch(KEY16);
    expect(configDirFor(req({ stateDir }), true)).not.toBe(dir);
    expect(configDirFor({ ...a, runDir: "/elsewhere" }, true)).toBe(dir);
  });

  it("without one (an older engine): under HOME as before; never persistent: in the runDir", () => {
    const r = req();
    expect(configDirFor(r, true).startsWith(join(r.home, ".polvo", "cursor") + "/")).toBe(true);
    expect(configDirFor({ ...r, stateDir: temp() }, false)).toBe(join(r.runDir, "cursor-config"));
  });

  it("an untrusted run never keeps its chat", () => {
    expect(keepsChats(req(), true)).toBe(true);
    expect(keepsChats(req(), false)).toBe(false);
    expect(keepsChats(req({ profile: "untrusted" }), true)).toBe(false);
  });
});

describe("making the chat store (users mode, chowns recorded)", () => {
  const runAs = { uid: 2001, gid: 2002 };

  it("cursor/ 2750 and the checkout's folder 2770, both host-owned in the run's group", async () => {
    const stateDir = temp();
    const r = req({ stateDir, runAs });
    const files = await write(r);
    const store = join(stateDir, "cursor");
    expect(files.configDir.startsWith(store + "/")).toBe(true);
    expect(mode(store)).toBe(0o2750);
    expect(mode(files.configDir)).toBe(0o2770);
    const config = join(files.configDir, "cli-config.json");
    expect(mode(config)).toBe(0o640);
    const me = process.getuid!();
    expect(chowns).toEqual([
      { path: store, uid: me, gid: 2002 },
      { path: files.configDir, uid: me, gid: 2002 },
      { path: config, uid: me, gid: 2002 },
    ]);
    // Never inside HOME.
    expect(existsSync(join(r.home, ".polvo"))).toBe(false);
  });

  it("the folder outlives the run; only cli-config.json is removed", async () => {
    const r = req({ stateDir: temp() });
    const files = await write(r);
    writeFileSync(join(files.configDir, "chat"), "kept");
    const { removeRunFiles } = await import("../src/files.js");
    await removeRunFiles(files);
    expect(existsSync(join(files.configDir, "chat"))).toBe(true);
    expect(existsSync(join(files.configDir, "cli-config.json"))).toBe(false);
  });

  it("a link the run user left as cli-config.json is replaced, never written through", async () => {
    const stateDir = temp();
    const r = req({ stateDir });
    const dir = configDirFor(r, true);
    mkdirSync(dir, { recursive: true });
    const target = join(temp(), "victim");
    writeFileSync(target, "untouched");
    chmodSync(target, 0o600);
    symlinkSync(target, join(dir, "cli-config.json"));
    await write(r);
    expect(readFileSync(target, "utf8")).toBe("untouched");
    expect(mode(target)).toBe(0o600);
    expect(lstatSync(join(dir, "cli-config.json")).isFile()).toBe(true);
  });

  // Review N1: a folder the run user put in its place is never walked by the host.
  it("users mode: a folder the run user left as cli-config.json fails the run, not deleted", async () => {
    const stateDir = temp();
    const r = req({ stateDir, runAs: { uid: process.getuid!(), gid: process.getgid!() } });
    const dir = configDirFor(r, true);
    mkdirSync(join(dir, "cli-config.json", "sub"), { recursive: true });
    writeFileSync(join(dir, "cli-config.json", "sub", "f"), "kept");
    await expect(write(r)).rejects.toMatchObject({ name: "ChatStoreError" });
    expect(readFileSync(join(dir, "cli-config.json", "sub", "f"), "utf8")).toBe("kept");
  });

  it("users mode: the end of a run removes files and empty folders, never a folder's contents", async () => {
    const d = temp();
    mkdirSync(join(d, "empty"));
    mkdirSync(join(d, "full", "deep"), { recursive: true });
    writeFileSync(join(d, "full", "deep", "f"), "kept");
    writeFileSync(join(d, "file"), "x");
    const { removeRunFiles } = await import("../src/files.js");
    await removeRunFiles({
      configDir: d,
      skillsDir: null,
      skills: [],
      home: null,
      written: [join(d, "file"), join(d, "empty"), join(d, "full"), join(d, "gone")],
      shared: true,
    });
    expect(existsSync(join(d, "file"))).toBe(false);
    expect(existsSync(join(d, "empty"))).toBe(false);
    expect(readFileSync(join(d, "full", "deep", "f"), "utf8")).toBe("kept");
  });

  it("a folder that cannot be made fails with ChatStoreError, and nothing is left", async () => {
    const parent = temp();
    chmodSync(parent, 0o500);
    const r = req({ stateDir: join(parent, "state") });
    await expect(write(r)).rejects.toMatchObject({ name: "ChatStoreError" });
    // Not persistent: the runDir as always, whatever the stateDir.
    const files = await write(r, false);
    expect(files.configDir).toBe(join(r.runDir, "cursor-config"));
  });
});

describe("a run whose chat store cannot be prepared", () => {
  const harness = (warn = vi.fn()) => ({
    warn,
    h: createCursorHarness({
      bin: FAKE_CLI_PATH,
      auth: fixedAuth({ kind: "apiKey", value: "key_test" }),
      features: { resume: true },
      log: { warn },
    }),
  });
  const unwritable = () => {
    const parent = temp();
    chmodSync(parent, 0o500);
    return join(parent, "state");
  };

  it("a new chat runs anyway: told and logged, its chat id not kept, its config in the runDir", async () => {
    const { h, warn } = harness();
    const r = req({ stateDir: unwritable() });
    r.env.FAKE_CLI_FIXTURE = fixture("tool.jsonl");
    const prepared = await h.prepare(r).catch((e: unknown) => e);
    // `prepare` alone (test prompt, conformance) goes the same way.
    expect(prepared).toMatchObject({ env: { CURSOR_CONFIG_DIR: join(r.runDir, "cursor-config") } });
    await (prepared as { cleanup(): Promise<void> }).cleanup();
    warn.mockClear();
    const { events } = await collectRun(await h.start(r));
    expect(events.some((e) => e.kind === "conversation")).toBe(false);
    const notice = events.find((e) => e.kind === "error");
    expect(notice).toMatchObject({ fatal: false });
    expect((notice as { message: string }).message.startsWith(CHAT_NOT_KEPT)).toBe(true);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(existsSync(join(r.runDir, "cursor-config"))).toBe(false);
  });

  it("a resume fails before anything starts, so the engine starts a fresh chat with the record", async () => {
    const { h } = harness();
    const r = req({ stateDir: unwritable(), conversationId: sessionOf("resume") });
    r.env.FAKE_CLI_FIXTURE = fixture("resume.jsonl");
    const { events } = await collectRun(await h.resume(r));
    expect(events).toEqual([
      expect.objectContaining({
        kind: "error",
        fatal: true,
        message: expect.stringMatching(/could not prepare the run.*chats in could not be prepared/),
      }),
    ]);
  });

  it("a stateDir that works: the chat is kept and its id reported", async () => {
    const { h, warn } = harness();
    const r = req({ stateDir: temp() });
    r.env.FAKE_CLI_FIXTURE = fixture("tool.jsonl");
    const { events } = await collectRun(await h.start(r));
    expect(events[0]).toEqual({ kind: "conversation", id: sessionOf("tool") });
    expect(warn).not.toHaveBeenCalled();
  });

  it("Check continue says why when the first chat could not be kept", () => {
    const first = summarizeCheckRun([
      { kind: "error", message: `${CHAT_NOT_KEPT}: x.`, fatal: false },
      { kind: "result", ok: true, text: "ok", stopReason: null } as never,
    ]);
    expect(judgeResumeCheck({ nonce: "w", first, second: null }).message).toMatch(
      /could not keep the first prompt's chat/,
    );
  });
});

describe("chat store deny rules", () => {
  it("the whole stateDir is denied to Read and Write; the old HOME store stays denied", () => {
    const r = req({ stateDir: "/var/lib/polvo/harness-state/abc" });
    const { deny } = cursorPermissions({
      req: r,
      skillsDir: null,
      configDir: "/var/lib/polvo/harness-state/abc/cursor/0123456789abcdef",
      home: null,
    });
    for (const rule of [
      "Read(/var/lib/polvo/harness-state/abc)",
      "Read(/var/lib/polvo/harness-state/abc/**)",
      "Write(/var/lib/polvo/harness-state/abc/**)",
      "Read(/var/lib/polvo/harness-state/abc/**/.*/**)",
      `Read(${r.home}/.polvo/cursor/**)`,
    ])
      expect(deny).toContain(rule);
    const without = cursorPermissions({ req: req(), skillsDir: null, configDir: "/x", home: null });
    expect(without.deny.some((d) => d.includes("harness-state"))).toBe(false);
  });
});
