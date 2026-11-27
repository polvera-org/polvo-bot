// An agent's own folder in the space's HOME (`ensureAgentDir`, sandcrab adoption Q9), for real:
// made as the space's run user inside a HOME the host cannot enter, 2770 with the space's group,
// again and again without harm, never through a link. It is tidiness, not a wall: the space's
// other agents run as the same user and open it; another space's run user cannot.
import { lstat } from "node:fs/promises";
import path from "node:path";

import { isWorkspaceError } from "@polvo/workspaces";
import { afterAll, describe, expect, it } from "vitest";

import {
  A,
  B,
  DENIED,
  IN_CONTAINER,
  buildSpace,
  removeSource,
  removeSpace,
  shAs,
  workspaces,
  writeAs,
} from "./support.js";
import type { SpaceFixture } from "./support.js";

const made: SpaceFixture[] = [];
afterAll(async () => {
  for (const f of made.splice(0)) await removeSpace(f);
  await removeSource();
}, 60_000);

const ensure = (f: SpaceFixture, agentSlug: string) =>
  workspaces.ensureAgentDir({ home: f.dirs.home!, agentSlug, runAs: f.runAs, gid: f.runAs.gid });

describe.skipIf(!IN_CONTAINER)("isolation: an agent's folder in the space's HOME", () => {
  it("is made as the run user, 2770 with the space's group, in a HOME the host cannot enter", async () => {
    const f = await buildSpace(A);
    made.push(f);
    const dir = await ensure(f, "ada");
    expect(dir).toBe(path.join(f.dirs.home!, "agents", "ada"));
    // The control: the host itself cannot look inside the HOME.
    await expect(lstat(dir)).rejects.toMatchObject({ code: "EACCES" });
    const st = await shAs(A, 'stat -c "%a %u %g %F" -- "$1" "$2"', path.dirname(dir), dir);
    expect(st.error, st.stderr).toBeNull();
    const line = `2770 ${A.uid} ${A.gid} directory`;
    expect(st.stdout.trim().split("\n")).toEqual([line, line]);
  }, 60_000);

  it("is made again without harm, and keeps what the agent left in it", async () => {
    const f = await buildSpace(A);
    made.push(f);
    const dir = await ensure(f, "ada");
    await writeAs(A, path.join(dir, "notes.txt"), "kept\n");
    expect(await ensure(f, "ada")).toBe(dir);
    const r = await shAs(A, 'cat -- "$1"', path.join(dir, "notes.txt"));
    expect(r.stdout.trim()).toBe("kept");
  }, 60_000);

  it("refuses a link the run user left in its place", async () => {
    const f = await buildSpace(A);
    made.push(f);
    const r = await shAs(A, 'mkdir -p -- "$1/agents" && ln -s -- "$2" "$1/agents/bram"', f.dirs.home!, f.dirs.scratch!);
    expect(r.error, r.stderr).toBeNull();
    const err = await ensure(f, "bram").catch((e: unknown) => e);
    expect(isWorkspaceError(err, "confinement")).toBe(true);
  }, 60_000);

  it("is tidiness, not a wall: the space's other agents open it, another space's run user cannot", async () => {
    const f = await buildSpace(A);
    made.push(f);
    const dir = await ensure(f, "ada");
    await writeAs(A, path.join(dir, "notes.txt"), "ada's\n");
    // Every agent of the space runs as A: Bram's run reads Ada's folder.
    const same = await shAs(A, 'cat -- "$1"', path.join(dir, "notes.txt"));
    expect(same.stdout.trim()).toBe("ada's");
    const other = await shAs(B, 'ls -- "$1"', dir);
    expect(other.ok).toBe(false);
    expect(other.stderr).toMatch(DENIED);
  }, 60_000);
});
