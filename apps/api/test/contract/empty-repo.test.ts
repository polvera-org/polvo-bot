// A GitHub repository with no commits yet as a folder (#125), live: the web app's settings client
// against the composed server, cloning from the fake GitHub's smart-HTTP server. The folder is
// added and says plainly that the repository has no commits yet (not "couldn't reach it"); once a
// first commit is there, Check prepares it again and it is ready.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { startFakeGithub, type FakeGithub } from "@polvo/plugin-github/testing";
import { workspaceCheckSchema, workspaceSchema } from "@polvo/shared";
import type { WorkspaceCreateInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable, removeDir, tempDir } from "../e2e/support/stack.js";
import { startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface SettingsClient {
  listWorkspaces(): Promise<unknown[]>;
  createWorkspace(body: WorkspaceCreateInput): Promise<unknown>;
  checkWorkspace(id: string): Promise<unknown>;
}

const REPO = "acme/fresh";
/** git's empty tree: a first commit with no files, made straight in the bare repository. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

describe.skipIf(!reachable)("an empty GitHub repository as a folder (#125)", () => {
  let m: Manage;
  let gh: FakeGithub;
  let web: SettingsClient;
  let tmp: string;
  let bare: string;

  const folderOf = async (id: string) =>
    z.array(workspaceSchema).parse(await web.listWorkspaces()).find((w) => w.id === id)!;
  /** The clone runs in the background: wait until it has an outcome. */
  const settled = (id: string) =>
    vi.waitFor(
      async () => {
        const w = await folderOf(id);
        expect(w.status).not.toBe("cloning");
        return w;
      },
      { timeout: 30_000, interval: 100 },
    );

  beforeAll(async () => {
    tmp = tempDir("polvo-empty-repo-");
    gh = await startFakeGithub({ gitRoot: path.join(tmp, "git") });
    gh.repo(REPO);
    bare = path.join(tmp, "git", `${REPO}.git`);
    mkdirSync(path.dirname(bare), { recursive: true });
    // What GitHub has for a repository just created: no commits, no branches.
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
    m = await startManage({ mode: "fake", env: { POLVO_GITHUB_API_BASE: gh.url, POLVO_GITHUB_GIT_BASE: gh.gitUrl! } });
    web = await m.web<SettingsClient>("api/settings.ts");
  });
  afterAll(async () => {
    await m?.stop();
    await gh?.close();
    if (tmp) removeDir(tmp);
  });

  it("is added, says it has no commits yet and what to do; a first commit makes it ready", async () => {
    const url = `${gh.gitUrl}/${REPO}.git`;
    const made = workspaceSchema.parse(await web.createWorkspace({ name: "fresh", source: { kind: "clone", url } }));
    expect(made).toMatchObject({ status: "cloning", problem: null });

    const failed = await settled(made.id);
    expect(failed.status).toBe("error");
    expect(failed.problem).toEqual({
      message: "This repository has no commits yet.",
      fix: "Add a first commit to its main branch (on GitHub, adding a README is enough), then check it again.",
    });

    // Check prepares it again; while the repository is still empty it says the same.
    const again = workspaceCheckSchema.parse(await web.checkWorkspace(made.id));
    expect(again).toMatchObject({ ok: false, message: "This repository has no commits yet. polvo is trying again." });
    expect(again.fix).toBe(failed.problem!.fix);
    expect((await settled(made.id)).problem?.message).toBe("This repository has no commits yet.");

    // The owner makes the first commit on GitHub: the next check makes the folder ready.
    const env = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@test.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@test.invalid" };
    const first = execFileSync("git", ["--git-dir", bare, "commit-tree", EMPTY_TREE, "-m", "Initial commit"], { env }).toString().trim();
    execFileSync("git", ["--git-dir", bare, "update-ref", "refs/heads/main", first]);
    workspaceCheckSchema.parse(await web.checkWorkspace(made.id));
    const ready = await settled(made.id);
    expect(ready).toMatchObject({ status: "ready", problem: null, defaultBranch: "main" });
    expect(workspaceCheckSchema.parse(await web.checkWorkspace(made.id))).toEqual({ ok: true, message: null, fix: null });
  });
});
