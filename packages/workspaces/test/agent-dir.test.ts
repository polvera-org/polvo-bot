// An agent's own folder in the space's harness HOME (`ensureAgentDir`, sandcrab adoption Q9):
// `<home>/agents/<slug>`, made when missing, a real directory, never a link. Without isolation
// here; the mode and owner as the run user are tested in the engine's isolation suite
// (packages/engine/test/isolation/agent-dir.test.ts).
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createWorkspaces, isWorkspaceError } from "../src/index.js";

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

/** A data folder with one space's HOME in it, and the workspaces over it. */
function setup() {
  const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-agent-dir-")));
  temps.push(tmp);
  const data = path.join(tmp, "data");
  const home = path.join(data, "agent-home", "0123456789abcdef0123456789abcdef");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const ws = createWorkspaces({ dataDir: data });
  const ensure = (agentSlug: string, at = home) =>
    ws.ensureAgentDir({ home: at, agentSlug, runAs: null, gid: null });
  return { tmp, data, home, ensure };
}

describe("ensureAgentDir", () => {
  it("makes <home>/agents/<slug> as a real directory and returns it", async () => {
    const { home, ensure } = setup();
    const dir = await ensure("ada");
    expect(dir).toBe(path.join(home, "agents", "ada"));
    const st = lstatSync(dir);
    expect(st.isDirectory()).toBe(true);
    expect(st.isSymbolicLink()).toBe(false);
  });

  it("gives each agent its own folder beside the others", async () => {
    const { home, ensure } = setup();
    expect(await ensure("ada")).not.toBe(await ensure("bram"));
    expect(lstatSync(path.join(home, "agents", "bram")).isDirectory()).toBe(true);
  });

  it("is idempotent: a second call keeps what the agent left there", async () => {
    const { ensure } = setup();
    const dir = await ensure("ada");
    writeFileSync(path.join(dir, "notes.txt"), "kept\n");
    expect(await ensure("ada")).toBe(dir);
    expect(readFileSync(path.join(dir, "notes.txt"), "utf8")).toBe("kept\n");
  });

  it("an existing space's HOME gets the folder and nothing in it moves", async () => {
    const { home, ensure } = setup();
    // What a harness CLI already keeps in the HOME of a deployed space, sign-in included.
    mkdirSync(path.join(home, ".claude"));
    writeFileSync(path.join(home, ".claude", "settings.json"), "{}\n");
    writeFileSync(path.join(home, ".claude.json"), "{}\n");
    mkdirSync(path.join(home, "tool-cache"));
    await ensure("ada");
    expect(readFileSync(path.join(home, ".claude", "settings.json"), "utf8")).toBe("{}\n");
    expect(readFileSync(path.join(home, ".claude.json"), "utf8")).toBe("{}\n");
    expect(lstatSync(path.join(home, "tool-cache")).isDirectory()).toBe(true);
  });

  it("refuses a slug that is not one: no climbing out, no nesting", async () => {
    const { tmp, home, ensure } = setup();
    for (const bad of ["..", ".", "../x", "a/b", "/abs", "", "Ada", "a..b", "-x", "a\0b", ".hidden"]) {
      const err = await ensure(bad).catch((e: unknown) => e);
      expect(isWorkspaceError(err, "config"), JSON.stringify(bad)).toBe(true);
    }
    // Nothing was made, in the HOME or above it.
    expect(() => lstatSync(path.join(home, "agents"))).toThrow();
    expect(() => lstatSync(path.join(tmp, "x"))).toThrow();
  });

  it("refuses a link left in place of the agent's folder, and leaves its target alone", async () => {
    const { tmp, home, ensure } = setup();
    const elsewhere = path.join(tmp, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(path.join(home, "agents"));
    symlinkSync(elsewhere, path.join(home, "agents", "ada"));
    const err = await ensure("ada").catch((e: unknown) => e);
    expect(isWorkspaceError(err, "confinement")).toBe(true);
    expect(lstatSync(path.join(home, "agents", "ada")).isSymbolicLink()).toBe(true);
  });

  it("refuses a link left in place of the agents folder", async () => {
    const { tmp, home, ensure } = setup();
    const elsewhere = path.join(tmp, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, path.join(home, "agents"));
    const err = await ensure("ada").catch((e: unknown) => e);
    expect(isWorkspaceError(err, "confinement")).toBe(true);
  });

  it("fails on a file in place of the agent's folder", async () => {
    const { home, ensure } = setup();
    mkdirSync(path.join(home, "agents"));
    writeFileSync(path.join(home, "agents", "ada"), "not a folder\n");
    await expect(ensure("ada")).rejects.toThrow();
    expect(readFileSync(path.join(home, "agents", "ada"), "utf8")).toBe("not a folder\n");
  });

  it("refuses a HOME outside the data folder, or one that is a link", async () => {
    const { tmp, data, ensure } = setup();
    const outside = path.join(tmp, "outside");
    mkdirSync(outside);
    expect(isWorkspaceError(await ensure("ada", outside).catch((e: unknown) => e), "confinement")).toBe(true);
    const linked = path.join(data, "agent-home", "fedcba9876543210fedcba9876543210");
    symlinkSync(outside, linked);
    expect(isWorkspaceError(await ensure("ada", linked).catch((e: unknown) => e), "confinement")).toBe(true);
    expect(() => lstatSync(path.join(outside, "agents"))).toThrow();
  });

  it("refuses a HOME that does not exist: the engine makes it first (ensureHome)", async () => {
    const { data, ensure } = setup();
    const missing = path.join(data, "agent-home", "ffffffffffffffffffffffffffffffff");
    expect(isWorkspaceError(await ensure("ada", missing).catch((e: unknown) => e), "notfound")).toBe(true);
  });
});
