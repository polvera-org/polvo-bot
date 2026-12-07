// The composer's branch list (workspace-composer plan S3, I8): a folder's own branches from its
// mirror, newest first, never `agent/*` nor `refs/polvo/*`, never a URL.
import { spawnSync } from "node:child_process";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { makeFixture, mirrorOf, newCheckout, sh, type Fixture } from "./helpers.js";

let f: Fixture;
let mirror: string;
beforeAll(async () => {
  f = makeFixture();
  // Committer dates set so the order is known: release/1.2 newest, then feature/x, then main.
  const at = (d: string) => ({ ...process.env, GIT_COMMITTER_DATE: d, GIT_AUTHOR_DATE: d });
  const commit = (branch: string, date: string) => {
    sh(f.owner, "checkout", "-q", "-b", branch, "main");
    const r = spawnSync(
      "git",
      ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", branch],
      { cwd: f.owner, env: at(date) },
    );
    if (r.status !== 0) throw new Error(String(r.stderr));
  };
  commit("feature/x", "2030-01-01T00:00:00Z");
  commit("release/1.2", "2030-02-01T00:00:00Z");
  sh(f.owner, "checkout", "-q", "main");
  mirror = await mirrorOf(f);
  await newCheckout(f); // leaves an agent/<slug> branch in the mirror
  sh(mirror, "update-ref", "refs/polvo/hidden", "refs/heads/main");
});
afterAll(() => f.cleanup());

describe("listBranches", () => {
  test("lists the folder's branches newest first, without agent/* or refs/polvo/*", async () => {
    expect(sh(mirror, "for-each-ref", "--format=%(refname)").split("\n")).toEqual(
      expect.arrayContaining([expect.stringMatching(/^refs\/heads\/agent\//), "refs/polvo/hidden"]),
    );
    const items = await f.ws.listBranches({ mirrorPath: mirror });
    expect(items.map((b) => b.name)).toEqual(["release/1.2", "feature/x", "main"]);
    expect(items[0]).toEqual({
      name: "release/1.2",
      sha: sh(mirror, "rev-parse", "refs/heads/release/1.2"),
      committedAt: "2030-02-01T00:00:00.000Z",
    });
    expect(JSON.stringify(items)).not.toMatch(/secret|https?:|agent\//);
  });

  test("filters by prefix and caps the count", async () => {
    expect((await f.ws.listBranches({ mirrorPath: mirror, q: "re" })).map((b) => b.name)).toEqual([
      "release/1.2",
    ]);
    expect((await f.ws.listBranches({ mirrorPath: mirror, q: "agent/" }))).toEqual([]);
    expect((await f.ws.listBranches({ mirrorPath: mirror, q: "*" }))).toEqual([]);
    expect((await f.ws.listBranches({ mirrorPath: mirror, limit: 2 })).map((b) => b.name)).toEqual([
      "release/1.2",
      "feature/x",
    ]);
  });

  test("refuses a path that is not a mirror", async () => {
    await expect(f.ws.listBranches({ mirrorPath: f.tmp + "/nowhere.git" })).rejects.toThrow();
  });
});
