// GET /api/workspaces/:id/branches (workspace-composer plan S3, I8): a folder's branches for the
// composer, never agent/* nor a URL; 409 not_git for a plain folder, not_ready while cloning.
import { setWorkspaceStatus, updateWorkspace } from "@polvo/db";
import { workspaceBranchesSchema, workspaceSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("workspace branches", () => {
  let w: World;
  let cookie: string;
  let space: string;
  const call = (method: "GET" | "POST", url: string, body?: unknown) =>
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
});
