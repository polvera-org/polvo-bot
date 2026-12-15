// A repository added by its address, with no GitHub token (#627), live: the web app's settings
// client against the composed server, cloning from the fake GitHub's smart-HTTP server. A public
// repository is copied with no login; a private or missing one says so plainly, and what to do;
// a github.com address that names no repository is refused before anything is saved.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { startFakeGithub, type FakeGithub } from "@polvo/plugin-github/testing";
import { GITHUB_ADDRESS_PROBLEM, GITHUB_ADDRESS_WITH_LOGIN, workspaceSchema } from "@polvo/shared";
import type { WorkspaceCreateInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable, removeDir, tempDir } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface SettingsClient {
  listWorkspaces(): Promise<unknown[]>;
  createWorkspace(body: WorkspaceCreateInput): Promise<unknown>;
}

const PUBLIC = "acme/open-thing";
/** git's empty tree. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

describe.skipIf(!reachable)("a GitHub repository added by its address, no token (#627)", () => {
  let m: Manage;
  let gh: FakeGithub;
  let web: SettingsClient;
  let tmp: string;

  const list = async () => z.array(workspaceSchema).parse(await web.listWorkspaces());
  /** The clone runs in the background: wait until it has an outcome. */
  const settled = (id: string) =>
    vi.waitFor(
      async () => {
        const w = (await list()).find((x) => x.id === id)!;
        expect(w.status).not.toBe("cloning");
        return w;
      },
      { timeout: 30_000, interval: 100 },
    );

  beforeAll(async () => {
    tmp = tempDir("polvo-github-address-");
    gh = await startFakeGithub({ gitRoot: path.join(tmp, "git") });
    gh.repo(PUBLIC);
    // A public repository with one commit on `trunk`, made straight in the bare repository.
    const bare = path.join(tmp, "git", `${PUBLIC}.git`);
    mkdirSync(path.dirname(bare), { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "trunk", bare]);
    const env = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@test.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@test.invalid" };
    const first = execFileSync("git", ["--git-dir", bare, "commit-tree", EMPTY_TREE, "-m", "Start"], { env }).toString().trim();
    execFileSync("git", ["--git-dir", bare, "update-ref", "refs/heads/trunk", first]);
    m = await startManage({ mode: "fake", env: { POLVO_GITHUB_API_BASE: gh.url, POLVO_GITHUB_GIT_BASE: gh.gitUrl! } });
    web = await m.web<SettingsClient>("api/settings.ts");
  });
  afterAll(async () => {
    await m?.stop();
    await gh?.close();
    if (tmp) removeDir(tmp);
  });

  it("copies a public repository with no login", async () => {
    const made = workspaceSchema.parse(
      await web.createWorkspace({ name: "open-thing", source: { kind: "clone", url: `${gh.gitUrl}/${PUBLIC}.git` }, defaultBranch: "trunk" }),
    );
    expect(made).toMatchObject({ status: "cloning", signedIn: false });
    expect(await settled(made.id)).toMatchObject({ status: "ready", problem: null, defaultBranch: "trunk" });
  });

  it("a private or missing repository says so, and how to copy a private one", async () => {
    const url = `${gh.gitUrl}/acme/hidden.git`;
    const made = workspaceSchema.parse(await web.createWorkspace({ name: "hidden", source: { kind: "clone", url } }));
    const failed = await settled(made.id);
    expect(failed.status).toBe("error");
    expect(failed.problem).toEqual({
      message: `Couldn't copy it from ${url}.`,
      fix: "polvo can't read acme/hidden: it is private or does not exist. To copy a private repository, connect GitHub first (Settings › GitHub), then add the folder again.",
    });
  });

  it("refuses a github.com address that names no repository, or carries a login, and saves nothing", async () => {
    const before = (await list()).length;
    for (const [url, message] of [
      ["https://github.com/acme", GITHUB_ADDRESS_PROBLEM],
      ["git@github.com:acme/app/tree/main", GITHUB_ADDRESS_PROBLEM],
      ["https://github.com/acme/app;rm -rf ~", GITHUB_ADDRESS_PROBLEM],
      ["https://me:ghp_never_saved@github.com/acme/app", GITHUB_ADDRESS_WITH_LOGIN],
    ] as const) {
      const bad = await refusal(web.createWorkspace({ name: "bad", source: { kind: "clone", url } }));
      expect(bad).toMatchObject({ status: 400, code: "validation_error", message });
      expect(JSON.stringify(bad)).not.toContain("ghp_never_saved");
    }
    expect((await list()).length).toBe(before);
  });
});
