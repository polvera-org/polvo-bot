// GET /api/workspaces/:id/branches (workspace-composer plan S3, I8): a folder's branches for the
// composer, never agent/* nor a URL; 409 not_git for a plain folder, not_ready while cloning.
import { execFileSync } from "node:child_process";
import { renameSync } from "node:fs";

import { getWorkspace, setWorkspaceStatus, updateWorkspace } from "@polvo/db";
import { workspaceBranchesSchema, workspaceSavedSchema, workspaceSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("workspace branches", () => {
  let w: World;
  let cookie: string;
  let space: string;
  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const folder = async (name: string) =>
    workspaceSchema.parse(
      (await call("POST", "/api/workspaces", { name, source: { kind: "path", path: w.gitRepo() } })).json(),
    );

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("lists a folder's branches, filtered and capped", async () => {
    const ws = await folder("Branches");
    const r = await call("GET", `/api/workspaces/${ws.id}/branches?refresh=true`);
    expect(r.statusCode).toBe(200);
    const body = workspaceBranchesSchema.parse(r.json());
    expect(body.defaultBranch).toBe(ws.defaultBranch);
    expect(body.items.map((b) => b.name)).toContain(ws.defaultBranch);
    expect(body.items.some((b) => b.name.startsWith("agent/"))).toBe(false);
    expect(r.body).not.toMatch(/https?:|\.git\b/);

    const none = await call("GET", `/api/workspaces/${ws.id}/branches?q=zz-nothing&limit=1`);
    expect(workspaceBranchesSchema.parse(none.json()).items).toEqual([]);
    expect((await call("GET", `/api/workspaces/${ws.id}/branches?limit=0`)).statusCode).toBe(400);
    expect((await call("GET", `/api/workspaces/${ws.id}/branches?refresh=yes`)).statusCode).toBe(400);
  });

  it("answers 409 not_ready while cloning, not_git for a plain folder, 404 for none", async () => {
    const ref = await w.spaceRef(space);
    const cloning = await folder("Cloning");
    await setWorkspaceStatus(ref, cloning.id, "cloning");
    const busy = await call("GET", `/api/workspaces/${cloning.id}/branches`);
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ error: { details: { reason: "not_ready" } } });

    const plain = await folder("Plain");
    await updateWorkspace(ref, plain.id, { baseBranch: null });
    const notGit = await call("GET", `/api/workspaces/${plain.id}/branches`);
    expect(notGit.statusCode).toBe(409);
    expect(notGit.json()).toMatchObject({ error: { details: { reason: "not_git" } } });

    const missing = await call("GET", "/api/workspaces/00000000-0000-4000-8000-000000000000/branches");
    expect(missing.statusCode).toBe(404);
  });

  it("refuses a target branch the folder's remote does not have, and warns when it cannot tell (#227)", async () => {
    const ws = await folder("Target");
    const ref = await w.spaceRef(space);
    const source = (await getWorkspace(ref, ws.id))!.sourcePath!;
    const patch = (defaultBranch: string) => call("PATCH", `/api/workspaces/${ws.id}`, { defaultBranch });

    // `dev` on a repository that only has `main`, as the lead's folder was: refused, nothing saved.
    const refused = await patch("dev");
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({
      error: {
        message: '"Target" has no branch "dev" on its remote. Make the branch there first, or pick one it has.',
        details: { reason: "branch_not_found" },
      },
    });
    expect((await getWorkspace(ref, ws.id))!.baseBranch).toBe("main");

    // Made on the remote since: found by the fetch the save does, and saved with no warning.
    execFileSync("git", ["branch", "dev"], { cwd: source, stdio: "pipe" });
    const saved = await patch("dev");
    expect(saved.statusCode).toBe(200);
    expect(workspaceSavedSchema.parse(saved.json())).toMatchObject({ defaultBranch: "dev", warning: null });

    // The remote cannot be read (offline, its login refused): saved, with a warning that says why.
    const away = `${source}-away`;
    renameSync(source, away);
    try {
      const unchecked = await patch("next");
      expect(unchecked.statusCode).toBe(200);
      expect(workspaceSavedSchema.parse(unchecked.json())).toMatchObject({
        defaultBranch: "next",
        warning:
          'Saved, but polvo could not check that "next" exists: the repository was not found. If it does not, new conversations in "Target" will not start.',
      });
    } finally {
      renameSync(away, source);
    }

    // A name change alone, or the same branch again, checks nothing.
    const renamed = await call("PATCH", `/api/workspaces/${ws.id}`, { name: "Target 2", defaultBranch: "next" });
    expect(workspaceSavedSchema.parse(renamed.json())).toMatchObject({ name: "Target 2", warning: null });

    // A folder still being copied over cannot be checked yet: saved, with a warning.
    await setWorkspaceStatus(ref, ws.id, "cloning");
    const cloning = await patch("main");
    expect(workspaceSavedSchema.parse(cloning.json()).warning).toBe(
      'Saved, but polvo could not check that "main" exists: the folder is not ready yet. If it does not, new conversations in "Target 2" will not start.',
    );
  });
});
