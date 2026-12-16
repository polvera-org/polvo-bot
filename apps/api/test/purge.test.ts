// The disk half of hard delete: which folders a space has, and removing them (read-only page
// versions included) without ever leaving the data folder.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NO_USERNS, PYTHON_BIN, bindLauncher, createLocalLauncher } from "@polvo/kernel/harness";
import { createFakeLauncher } from "@polvo/kernel/testing";
import { createWorkspaces } from "@polvo/workspaces";
import { afterEach, describe, expect, it, vi } from "vitest";

import { heldUids, holdUid } from "../src/ops/held-uids.js";
import type { AsRunUser } from "../src/purge.js";
import { removePagesLeftovers, removeUnder, runUserOf, spaceFolders, stopRunUser } from "../src/purge.js";

const made: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-purge-")));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) {
    // A test may leave a parent read-only (a removal that fails).
    for (const sub of ["agent-home", "checkouts"]) if (existsSync(path.join(d, sub))) chmodSync(path.join(d, sub), 0o755);
    rmSync(d, { recursive: true, force: true });
  }
});

describe("purge: a space's folders", () => {
  it("lists every per-space root by hex, and each run folder by id", () => {
    const hex = "0123456789abcdef0123456789abcdef";
    const run = "11111111-2222-4333-8444-555555555555";
    expect(spaceFolders({ schemaName: `space_${hex}` }, [run])).toEqual([
      `repos/${hex}`,
      `checkouts/${hex}`,
      `scratch/${hex}`,
      `memory/${hex}`,
      `agent-home/${hex}`,
      `harness-state/${hex}`,
      `policy/${hex}`,
      `attachments/${hex}`,
      `runs/${run}`,
    ]);
    expect(() => spaceFolders({ schemaName: "public" }, [])).toThrow();
  });
});

describe("purge: removeUnder", () => {
  it("removes a read-only tree", async () => {
    const root = temp();
    const v = path.join(root, "memory/abc/notes/v1");
    mkdirSync(v, { recursive: true });
    writeFileSync(path.join(v, "index.md"), "x");
    chmodSync(path.join(v, "index.md"), 0o444);
    chmodSync(v, 0o555);
    expect(await removeUnder(root, "memory/abc")).toBe(true);
    expect(existsSync(path.join(root, "memory/abc"))).toBe(false);
  });

  it("removes a space's harness state (Cursor's chats), keeping the shared root", async () => {
    const root = temp();
    const chats = path.join(root, "harness-state/abc/cursor/0123456789abcdef/chats/x");
    mkdirSync(chats, { recursive: true });
    writeFileSync(path.join(chats, "store.db"), "transcript");
    chmodSync(path.join(chats, "store.db"), 0o600);
    // The modes the engine gives them (harness-state.ts).
    chmodSync(path.join(root, "harness-state/abc/cursor"), 0o2750);
    chmodSync(path.join(root, "harness-state/abc"), 0o2750);
    chmodSync(path.join(root, "harness-state"), 0o711);
    expect(await removeUnder(root, "harness-state/abc")).toBe(true);
    expect(existsSync(path.join(root, "harness-state/abc"))).toBe(false);
    expect(existsSync(path.join(root, "harness-state"))).toBe(true);
  });

  it("is done when the folder is not there", async () => {
    expect(await removeUnder(temp(), "checkouts/none")).toBe(true);
  });

  it("removes a link, never what it points at", async () => {
    const root = temp();
    const outside = temp();
    writeFileSync(path.join(outside, "keep.txt"), "mine");
    mkdirSync(path.join(root, "memory"), { recursive: true });
    symlinkSync(outside, path.join(root, "memory/abc"));
    expect(await removeUnder(root, "memory/abc")).toBe(true);
    expect(existsSync(path.join(outside, "keep.txt"))).toBe(true);
  });

  it("refuses a path outside the data folder", async () => {
    const root = temp();
    await expect(removeUnder(root, "../elsewhere")).rejects.toThrow(/outside/);
    await expect(removeUnder(root, "")).rejects.toThrow(/outside/);
    await expect(removeUnder(root, "/etc")).rejects.toThrow(/outside/);
  });
});

// W13: users isolation. Two uids cannot be had here (and macOS has no setpriv), so these prove the
// wiring: which folders go to the run user, with which path, and that a uid stays held while a
// leftover exists. That the run user really empties its 0700 HOME is checked on the homelab.
const HEX = "0123456789abcdef0123456789abcdef";
const RUN = "11111111-2222-4333-8444-555555555555";
const RUN_AS = { uid: 61001, gid: 61001 };

/** Records what would be removed as the run user; removes nothing. */
const recorder = () => {
  const calls: string[] = [];
  const as: AsRunUser = {
    runAs: RUN_AS,
    removeDirectory: (o) => Promise.resolve(void calls.push(`as ${o.runAs?.uid ?? "host"}: ${o.path}`)),
  };
  return { calls, as };
};

describe("purge: users isolation", () => {
  it("removes every folder a run user writes into as that user first, run folders child by child", async () => {
    const root = temp();
    const folders = spaceFolders({ schemaName: `space_${HEX}` }, [RUN]);
    for (const rel of folders) mkdirSync(path.join(root, rel), { recursive: true });
    mkdirSync(path.join(root, "runs", RUN, "cursor-home-a"));
    const { calls, as } = recorder();
    for (const rel of folders) expect(await removeUnder(root, rel, undefined, as)).toBe(true);
    expect(calls).toEqual([
      ...["checkouts", "scratch", "memory", "agent-home", "harness-state"].map((r) => `as 61001: ${path.join(root, r, HEX)}`),
      `as 61001: ${path.join(root, "runs", RUN, "cursor-home-a")}`,
    ]);
    for (const rel of folders) expect(existsSync(path.join(root, rel))).toBe(false);
  });

  it("goes through the workspaces' run-user removal: setpriv, the checked path, a planted link removed as a link", async () => {
    const root = temp();
    const bin = temp();
    const outside = temp();
    writeFileSync(path.join(outside, "keep.txt"), "mine");
    const log = path.join(bin, "calls.log");
    const setpriv = path.join(bin, "setpriv");
    writeFileSync(setpriv, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n`, { mode: 0o755 });
    const ws = createWorkspaces({ dataDir: root, launcher: createLocalLauncher({ bins: { setpriv } }) });
    const home = path.join(root, "agent-home", HEX);
    mkdirSync(path.join(home, ".cache"), { recursive: true });
    symlinkSync(outside, path.join(home, "escape"));
    mkdirSync(path.join(root, "scratch"));
    symlinkSync(outside, path.join(root, "scratch", HEX));
    const as = runUserOf(
      { config: { isolation: "users" } as never, workspaces: ws },
      { harnessUid: RUN_AS.uid, harnessGid: RUN_AS.gid },
    );
    expect(as?.runAs).toEqual(RUN_AS);
    expect(await removeUnder(root, `agent-home/${HEX}`, undefined, as)).toBe(true);
    expect(await removeUnder(root, `scratch/${HEX}`, undefined, as)).toBe(true);
    const lines = readFileSync(log, "utf8").trim().split("\n");
    const drop = `--reuid=61001 --regid=61001 --clear-groups --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs -- ${PYTHON_BIN} ${NO_USERNS.join(" ")}`;
    // Only the HOME went to the run user; the scratch link was unlinked by the host, never followed.
    // It empties the HOME with find, which follows no link (review N1); the host then only rmdirs.
    expect(lines).toEqual([`${drop} /bin/chmod -R u+rwX -- ${home}`, `${drop} /usr/bin/find -P ${home} -xdev -mindepth 1 -delete`]);
    expect(existsSync(home)).toBe(false);
    expect(existsSync(path.join(root, "scratch", HEX))).toBe(false);
    expect(existsSync(path.join(outside, "keep.txt"))).toBe(true);
  });

  it("none isolation, or no uid: the host removes alone", () => {
    const ws = { removeDirectory: vi.fn(() => Promise.resolve()) };
    const uid = { harnessUid: 61001, harnessGid: 61001 };
    expect(runUserOf({ config: { isolation: "none" } as never, workspaces: ws }, uid)).toBeNull();
    expect(runUserOf({ config: { isolation: "users" } as never, workspaces: ws }, { harnessUid: null, harnessGid: null })).toBeNull();
    expect(runUserOf({ config: { isolation: "users" } as never }, uid)).toBeNull();
    expect(ws.removeDirectory).not.toHaveBeenCalled();
  });

  it("refuses a path outside the data folder before the run user is asked", async () => {
    const root = temp();
    const { calls, as } = recorder();
    await expect(removeUnder(root, "../agent-home", undefined, as)).rejects.toThrow(/outside/);
    await expect(removeUnder(root, "/etc", undefined, as)).rejects.toThrow(/outside/);
    expect(calls).toEqual([]);
  });

  it("a folder it cannot remove is reported, and its uid stays held until it is gone", async () => {
    const root = temp();
    const folders = spaceFolders({ schemaName: `space_${HEX}` }, []);
    mkdirSync(path.join(root, "agent-home", HEX), { recursive: true });
    await holdUid(root, RUN_AS.uid, folders);
    // The host cannot remove it (stands in for a run user's 0700 HOME it cannot empty).
    chmodSync(path.join(root, "agent-home"), 0o555);
    const { as } = recorder();
    const error = vi.fn();
    expect(await removeUnder(root, `agent-home/${HEX}`, { warn: vi.fn(), error }, as)).toBe(false);
    expect(error).toHaveBeenCalledWith({ path: `agent-home/${HEX}`, err: expect.objectContaining({ code: "EACCES" }) }, expect.any(String));
    expect(await heldUids(root)).toEqual(new Set([RUN_AS.uid]));
    chmodSync(path.join(root, "agent-home"), 0o755);
    expect(await removeUnder(root, `agent-home/${HEX}`, undefined, as)).toBe(true);
    expect(await heldUids(root)).toEqual(new Set());
  });

  it("kills the run user's processes before anything is released, and stops the delete when one is left", async () => {
    const as = { runAs: RUN_AS };
    const kill = vi.fn((uid: number) => Promise.resolve(uid === RUN_AS.uid));
    await stopRunUser(as, kill);
    expect(kill).toHaveBeenCalledWith(RUN_AS.uid);
    // Something survived the kill, or the kill could not run: nothing may be released.
    await expect(stopRunUser(as, () => Promise.resolve(false))).rejects.toThrow(
      /Processes of the space's run user \(uid 61001\) could not be stopped/,
    );
    await expect(stopRunUser(as, () => Promise.reject(new Error("setpriv: ENOENT")))).rejects.toThrow(/could not be stopped/);
    // No run user (isolation none): nothing to kill.
    const none = vi.fn(() => Promise.resolve(true));
    await stopRunUser(null, none);
    expect(none).not.toHaveBeenCalled();
  });

  it("by default the kill is the bound launcher's sweep of the run user, with no grace", async () => {
    let cleared = true;
    const launcher = createFakeLauncher({ sweep: () => cleared });
    const unbind = bindLauncher(launcher);
    try {
      await stopRunUser({ runAs: RUN_AS });
      expect(launcher.calls).toEqual([{ kind: "sweep", as: { kind: "run", runAs: RUN_AS }, graceMs: 0 }]);
      cleared = false;
      await expect(stopRunUser({ runAs: RUN_AS })).rejects.toThrow(/could not be stopped/);
    } finally {
      unbind();
    }
  });

  it("a hold names only folders inside the data folder, and a line it cannot read holds nothing", async () => {
    const root = temp();
    const outside = temp();
    await holdUid(root, 61002, [`../${path.basename(outside)}`, "/etc"]);
    writeFileSync(path.join(root, "held-uids.jsonl"), "not json\n", { flag: "a" });
    expect(await heldUids(root)).toEqual(new Set());
    await expect(holdUid(root, -1, [])).rejects.toThrow();
  });
});

describe("purge: what Pages left (#620)", () => {
  const log = () => ({ warn: vi.fn(), error: vi.fn() });

  it("deletes the published page versions and unfinished uploads once, and says so in the log", async () => {
    const root = temp();
    const v = path.join(root, "pages/spaces/abc/page/deploys/v1");
    mkdirSync(v, { recursive: true });
    writeFileSync(path.join(v, "index.html"), "x");
    chmodSync(path.join(v, "index.html"), 0o444);
    chmodSync(v, 0o555);
    mkdirSync(path.join(root, "pages/staging/u1"), { recursive: true });
    const l = log();
    expect(await removePagesLeftovers(root, l)).toBe(true);
    expect(existsSync(path.join(root, "pages/spaces"))).toBe(false);
    expect(existsSync(path.join(root, "pages/staging"))).toBe(false);
    // The folder itself is the container's (its entrypoint makes it): left, empty.
    expect(existsSync(path.join(root, "pages"))).toBe(true);
    expect(l.warn).toHaveBeenCalledTimes(1);
    expect(l.warn.mock.calls[0]!.at(-1)).toMatch(/^Pages were removed/);
    expect(l.error).not.toHaveBeenCalled();

    const again = log();
    expect(await removePagesLeftovers(root, again)).toBe(false);
    expect(again.warn).not.toHaveBeenCalled();
  });

  it("does nothing on an install that never had pages", async () => {
    const root = temp();
    mkdirSync(path.join(root, "pages"));
    const l = log();
    expect(await removePagesLeftovers(root, l)).toBe(false);
    expect(await removePagesLeftovers(temp(), l)).toBe(false);
    expect(l.warn).not.toHaveBeenCalled();
  });
});
