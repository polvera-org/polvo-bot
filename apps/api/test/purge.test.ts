// The disk half of hard delete: which folders a space has, and removing them (read-only page
// versions included) without ever leaving the data folder.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { removeUnder, spaceFolders } from "../src/purge.js";

const made: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-purge-")));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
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
      `pages/spaces/${hex}`,
      `runs/${run}`,
    ]);
    expect(() => spaceFolders({ schemaName: "public" }, [])).toThrow();
  });
});

describe("purge: removeUnder", () => {
  it("removes a read-only tree (a published page version)", async () => {
    const root = temp();
    const v = path.join(root, "pages/spaces/abc/page/deploys/v1");
    mkdirSync(v, { recursive: true });
    writeFileSync(path.join(v, "index.html"), "x");
    chmodSync(path.join(v, "index.html"), 0o444);
    chmodSync(v, 0o555);
    expect(await removeUnder(root, "pages/spaces/abc")).toBe(true);
    expect(existsSync(path.join(root, "pages/spaces/abc"))).toBe(false);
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
