// The folder picker of "A folder I have" (#626): `GET /api/workspaces/browse` lists the folders on
// the computer running polvo, from its home folder. Folders only, dot-folders on request, and the
// sensitive ones (`.ssh`, `.gnupg`, `.aws`, ...) never listed nor opened.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { addMember } from "@polvo/db";
import { folderBrowseSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("GET /api/workspaces/browse", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;
  let root: string;
  let home: string;

  const browse = (query: Record<string, string> = {}) =>
    w.call("GET", `/api/workspaces/browse?${new URLSearchParams(query).toString()}`, { cookie, space });
  const listed = async (query: Record<string, string> = {}) => {
    const r = await browse(query);
    expect(r.statusCode, r.body).toBe(200);
    return folderBrowseSchema.parse(r.json());
  };
  const names = async (query: Record<string, string> = {}) => (await listed(query)).folders.map((f) => f.name);

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-browse-")));
    home = path.join(root, "home");
    for (const d of ["work/site", "work/notes", "Zeta", "alpha", ".config/app", ".ssh", ".gnupg", ".aws", "credentials", "Docs"])
      mkdirSync(path.join(home, d), { recursive: true });
    writeFileSync(path.join(home, "readme.txt"), "a file");
    writeFileSync(path.join(home, ".ssh", "id_ed25519"), "secret");
    writeFileSync(path.join(home, ".profile"), "a dot file");
    // Links: to a folder (listed at its real place), to sensitive places (never), to a file and to nothing.
    symlinkSync(path.join(home, "work"), path.join(home, "work-link"));
    symlinkSync(path.join(home, ".ssh"), path.join(home, "keys"));
    symlinkSync(path.join(home, ".aws"), path.join(home, "work", "cloud"));
    symlinkSync(path.join(home, "readme.txt"), path.join(home, "readme-link"));
    symlinkSync(path.join(home, "gone"), path.join(home, "dangling"));

    w = await startWorld({ env: { HOME: home } });
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    userId = s.userId;
  });
  afterAll(async () => {
    await w?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("starts at the home folder and lists its folders only, sorted, without dot-folders", async () => {
    const r = await listed();
    expect(r.path).toBe(home);
    expect(r.home).toBe(home);
    expect(r.parent).toBe(root);
    expect(r.truncated).toBe(false);
    // No files (readme.txt, .profile, readme-link), no dangling link, no sensitive place.
    expect(r.folders).toEqual([
      { name: "alpha", path: path.join(home, "alpha") },
      { name: "Docs", path: path.join(home, "Docs") },
      { name: "work", path: path.join(home, "work") },
      // A link to a folder is listed under its own name, with the folder's real path.
      { name: "work-link", path: path.join(home, "work") },
      { name: "Zeta", path: path.join(home, "Zeta") },
    ]);
  });

  it("goes down into a folder and back up to its parent", async () => {
    const down = await listed({ path: path.join(home, "work") });
    expect(down.path).toBe(path.join(home, "work"));
    expect(down.parent).toBe(home);
    // `cloud` links to ~/.aws: never listed.
    expect(down.folders.map((f) => f.name)).toEqual(["notes", "site"]);
    const up = await listed({ path: down.parent! });
    expect(up.path).toBe(home);
    // `~` paths and `..` work as the folder field does.
    expect((await listed({ path: "~/work/site" })).path).toBe(path.join(home, "work", "site"));
    expect((await listed({ path: path.join(home, "work", "..") })).path).toBe(home);
    // Through a link: the real folder.
    expect((await listed({ path: path.join(home, "work-link") })).path).toBe(path.join(home, "work"));
    // The top of the disk has no parent.
    expect((await listed({ path: "/" })).parent).toBeNull();
  });

  it("shows dot-folders only when asked, and never the sensitive ones", async () => {
    expect(await names({ showHidden: "true" })).toEqual([".config", "alpha", "Docs", "work", "work-link", "Zeta"]);
    expect(await names({ showHidden: "1" })).toContain(".config");
    expect(await names({ showHidden: "false" })).not.toContain(".config");
  });

  it("refuses to open a sensitive folder, whatever the spelling or the way in", async () => {
    for (const p of [
      path.join(home, ".ssh"),
      path.join(home, ".gnupg"),
      path.join(home, ".aws"),
      "~/.ssh",
      path.join(home, ".SSH"),
      path.join(home, "work", "..", ".ssh"),
      path.join(home, "credentials"),
      // Links into one: refused by where they land.
      path.join(home, "keys"),
      path.join(home, "work", "cloud"),
    ]) {
      for (const showHidden of ["0", "1"]) {
        const r = await browse({ path: p, showHidden });
        expect(r.statusCode, p).toBe(403);
        expect(r.json<{ error: { message: string } }>().error.message).toMatch(/never opens/);
      }
    }
  });

  it("answers plainly for a missing folder, a file and a relative path", async () => {
    const missing = await browse({ path: path.join(home, "nope") });
    expect(missing.statusCode).toBe(404);
    expect(missing.json<{ error: { message: string } }>().error.message).toBe(`There is no folder at ${path.join(home, "nope")}.`);
    const file = await browse({ path: path.join(home, "readme.txt") });
    expect(file.statusCode).toBe(400);
    expect(file.json<{ error: { message: string } }>().error.message).toBe(`${path.join(home, "readme.txt")} is a file, not a folder.`);
    expect((await browse({ path: path.join(home, "dangling") })).statusCode).toBe(404);
    const relative = await browse({ path: "work/site" });
    expect(relative.statusCode).toBe(400);
    expect(relative.json<{ error: { message: string } }>().error.message).toMatch(/full path/);
  });

  it("is the space owner's alone", async () => {
    await addMember({ spaceId: space, userId, role: "member" });
    try {
      const r = await browse();
      expect(r.statusCode).toBe(403);
      expect(r.json<{ error: { message: string } }>().error.message).toBe(
        "Only the space's owner can look at folders on this computer.",
      );
    } finally {
      await addMember({ spaceId: space, userId, role: "owner" });
    }
    expect((await w.call("GET", "/api/workspaces/browse", { space })).statusCode).toBe(401);
  });
});
