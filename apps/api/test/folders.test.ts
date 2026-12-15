// The agent's folders from a create or patch body (multi-folder design): the default and the extras.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { GITHUB_ADDRESS_PROBLEM, GITHUB_ADDRESS_WITH_LOGIN } from "@polvo/shared";
import { afterAll, describe, expect, it } from "vitest";

import { foldersOf } from "../src/modules/agents/agents.routes.js";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

describe("foldersOf", () => {
  it("changes nothing when the body names no folder", () => {
    expect(foldersOf({})).toBeUndefined();
  });

  it("create: the first folder is the default unless one is named", () => {
    expect(foldersOf({ workspaceIds: [A, B] })).toEqual({ defaultWorkspaceId: A, extras: [B] });
    // A null default is scratch: every listed folder is an extra.
    expect(foldersOf({ defaultWorkspaceId: null, workspaceIds: [A, B] })).toEqual({
      defaultWorkspaceId: null,
      extras: [A, B],
    });
    expect(foldersOf({ defaultWorkspaceId: B, workspaceIds: [A, B, A] })).toEqual({
      defaultWorkspaceId: B,
      extras: [A],
    });
    // A named default that is not listed is still the default.
    expect(foldersOf({ defaultWorkspaceId: C, workspaceIds: [A] })).toEqual({
      defaultWorkspaceId: C,
      extras: [A],
    });
    expect(foldersOf({ defaultWorkspaceId: null, workspaceIds: [] })).toEqual({
      defaultWorkspaceId: null,
      extras: [],
    });
  });

  it("patch: a list keeps the current default when it is listed, else takes the first", () => {
    const current = { defaultWorkspaceId: B, extraWorkspaceIds: [C] };
    expect(foldersOf({ workspaceIds: [A, B] }, current)).toEqual({ defaultWorkspaceId: B, extras: [A] });
    expect(foldersOf({ workspaceIds: [C, A] }, current)).toEqual({ defaultWorkspaceId: C, extras: [A] });
    expect(foldersOf({ workspaceIds: [] }, current)).toEqual({ defaultWorkspaceId: null, extras: [] });
    expect(foldersOf({ defaultWorkspaceId: null, workspaceIds: [A, B] }, current)).toEqual({
      defaultWorkspaceId: null,
      extras: [A, B],
    });
  });

  it("patch: only a default replaces it and keeps the extras, never adding the old default", () => {
    const current = { defaultWorkspaceId: A, extraWorkspaceIds: [B, C] };
    expect(foldersOf({ defaultWorkspaceId: B }, current)).toEqual({ defaultWorkspaceId: B, extras: [C] });
    // Scratch as the default keeps the extras.
    expect(foldersOf({ defaultWorkspaceId: null }, current)).toEqual({ defaultWorkspaceId: null, extras: [B, C] });
  });
});

describe("cloneAddress", async () => {
  const { cloneAddress } = await import("../src/modules/settings/folders.js");
  it("clones a GitHub repository over HTTPS, whichever way its address was pasted (#627)", () => {
    for (const pasted of [
      "https://github.com/polvera-org/polvo-bot",
      "https://github.com/polvera-org/polvo-bot/",
      " https://github.com/polvera-org/polvo-bot.git ",
      "git@github.com:polvera-org/polvo-bot.git",
      "git@github.com:polvera-org/polvo-bot",
      "ssh://git@github.com/polvera-org/polvo-bot.git",
    ])
      expect(cloneAddress(pasted)).toEqual({ url: "https://github.com/polvera-org/polvo-bot.git" });
  });

  it("leaves other hosts' addresses to git, as written", () => {
    expect(cloneAddress("git@gitlab.com:acme/app.git")).toEqual({ url: "git@gitlab.com:acme/app.git" });
    expect(cloneAddress(" http://127.0.0.1:9/acme/app.git ")).toEqual({ url: "http://127.0.0.1:9/acme/app.git" });
  });

  it("refuses a github.com address that names no repository, and one with a login in it", () => {
    expect(cloneAddress("https://github.com/acme")).toEqual({ problem: GITHUB_ADDRESS_PROBLEM });
    expect(cloneAddress("https://github.com/acme/app/tree/main")).toEqual({ problem: GITHUB_ADDRESS_PROBLEM });
    expect(cloneAddress("git@github.com:acme/../app.git")).toEqual({ problem: GITHUB_ADDRESS_PROBLEM });
    expect(cloneAddress("https://me:ghp_x@github.com/acme/app")).toEqual({ problem: GITHUB_ADDRESS_WITH_LOGIN });
  });
});

describe("expandHome", async () => {
  const { expandHome } = await import("../src/modules/settings/folders.js");
  it("takes the home folder from the host's settings, and leaves other paths alone", () => {
    expect(expandHome("~", { home: "/home/owner" })).toBe("/home/owner");
    expect(expandHome("~/polvo-workspaces/app", { home: "/home/owner" })).toBe(
      "/home/owner/polvo-workspaces/app",
    );
    expect(expandHome("/srv/app", { home: "/home/owner" })).toBe("/srv/app");
    expect(expandHome("~")).toBe(os.homedir());
  });
});

describe("makeEmptyProject and folderProblem", async () => {
  const { folderProblem, makeEmptyProject } = await import("../src/modules/settings/folders.js");
  const tmp = mkdtempSync(path.join(os.tmpdir(), "polvo-folders-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const env = { home: tmp, path: process.env.PATH ?? null };

  it("a new empty project is a git project with a first commit", async () => {
    const dir = path.join(tmp, "fresh");
    await makeEmptyProject(dir, "main", env);
    expect(await folderProblem(dir, env)).toBeNull();
  });

  it("says what is wrong with a folder", async () => {
    expect(await folderProblem(path.join(tmp, "missing"), env)).toMatchObject({ ok: false });
    const plain = path.join(tmp, "plain");
    mkdirSync(plain);
    expect(await folderProblem(plain, env)).toMatchObject({
      message: "That folder is not a git project.",
    });
  });
});

describe("problemOf and folderProblemOf", async () => {
  const { CLONE_FIX, folderProblemOf, problemOf } = await import("../src/modules/settings/folders.js");
  const clone = { sourceKind: "clone", sourcePath: null, cloneUrl: "https://github.com/acme/fresh.git", baseBranch: "trunk" };

  it("a clone with no commits yet says so and names the branch to start, whatever comes before git's words (#125)", () => {
    for (const statusDetail of ["the repository has no commits yet", "EngineError: the repository has no commits yet"])
      expect(problemOf({ ...clone, statusDetail })).toEqual({
        ok: false,
        message: "This repository has no commits yet.",
        fix: "Add a first commit to its trunk branch (on GitHub, adding a README is enough), then check it again.",
      });
    // A repository with refs but no branch is not "no commits": git's failure stays generic.
    expect(problemOf({ ...clone, statusDetail: "EngineError: the repository has no branches" }).message).toBe(
      "Couldn't copy it from https://github.com/acme/fresh.git.",
    );
  });

  it("a failed clone names the cause git gave, never git's own words (#227)", () => {
    const detail = (line: string) => `git clone failed (exit 128): remote: Not here. ${line}`;
    expect(problemOf({ ...clone, statusDetail: detail("fatal: repository 'https://github.com/acme/fresh.git/' not found") })).toEqual({
      ok: false,
      message: "Couldn't copy it from https://github.com/acme/fresh.git: the repository was not found.",
      fix: CLONE_FIX,
    });
    expect(problemOf({ ...clone, statusDetail: detail("fatal: Could not resolve host: github.com") }).message).toBe(
      "Couldn't copy it from https://github.com/acme/fresh.git: polvo could not reach the remote.",
    );
    // Words polvo does not know: the cause stays out, nothing of git's output is quoted.
    expect(problemOf({ ...clone, statusDetail: "git clone failed (exit 1): something odd" }).message).toBe(
      "Couldn't copy it from https://github.com/acme/fresh.git.",
    );
  });

  it("the list's problem is there only after a failed prepare", () => {
    const failed = { ...clone, statusDetail: "the repository has no commits yet" };
    expect(folderProblemOf({ ...failed, status: "error" })?.message).toBe("This repository has no commits yet.");
    expect(folderProblemOf({ ...failed, status: "ready" })).toBeNull();
    expect(folderProblemOf({ ...failed, status: "cloning" })).toBeNull();
  });
});
