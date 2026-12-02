// The host side: control files stripped in the checkout and its parents up to the checkout root,
// never above it and never through a symlink; a removal that fails refuses the run; the artifacts,
// homes, HOME and argv rules of `prepareAcpRun`.
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { isCodedError } from "@polvo/base";
import type { RunAs, RunRequest } from "@polvo/kernel";
import type { execCapture } from "@polvo/kernel/harness";
import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { prepareAcpRun } from "../src/local.js";
import { stripControlFiles, type AcpAuth, type AcpLink, type AcpProfile } from "../src/index.js";
import { TEST_PROFILE, testOptions } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

function req(over: Partial<RunRequest> = {}) {
  const r = tempRunRequest(over);
  made.push(r);
  return r;
}
/** A run user with this process's group, so the modes polvo sets hold without privileges. */
const fakeRunAs = (): RunAs => ({ uid: 12345, gid: process.getgid?.() ?? 0 });

interface ExecCall {
  bin: string;
  args: string[];
  runAs: RunAs | null;
}

/**
 * Stands in for a command run as the run user: records it and, with `act`, does what it says (the
 * owner-rights `find … -exec chmod` changes nothing here: the test owns every folder). `rmFails`:
 * the delete fails with that stderr and leaves everything.
 */
function fakeExec(calls: ExecCall[], act = true, rmFails?: string): typeof execCapture {
  return (bin, args, opts) => {
    calls.push({ bin, args, runAs: opts.runAs ?? null });
    if (bin === "/bin/rm" && rmFails !== undefined)
      return Promise.resolve({ ok: false, code: 1, stdout: "", stderr: rmFails, error: "exit 1" });
    if (act && bin === "/bin/rm") for (const p of args.slice(2)) rmSync(p, { recursive: true, force: true });
    if (act && bin === "/usr/bin/find" && args.includes("-delete") && existsSync(args[1]!))
      for (const e of readdirSync(args[1]!)) rmSync(join(args[1]!, e), { recursive: true, force: true });
    return Promise.resolve({ ok: true, code: 0, stdout: "", stderr: "", error: null });
  };
}

/** The owner-rights pass before a delete of the control path whose first part is `top`. */
const ownerRights = (top: string) => ["-P", top, "-xdev", "-type", "d", "-exec", "/bin/chmod", "u+rwx", "{}", ";"];

const put = (path: string, content = "x") => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
};

/** A checkout root (`.git`) above the workdir, a folder above it, and control files at each level. */
function checkout() {
  const r = req();
  const above = join(r.workdir, "outer");
  const root = join(above, "repo");
  const cwd = join(root, "pkg");
  mkdirSync(join(root, ".git"), { recursive: true });
  for (const dir of [above, root, cwd]) {
    put(join(dir, ".testagent", "hooks.json"));
    put(join(dir, ".gemini", "config.json"));
    put(join(dir, ".gemini", "GEMINI.md"));
  }
  return { r, above, root, cwd };
}

describe("stripControlFiles", () => {
  it("removes the listed paths in the root and each parent up to the checkout root, not above", async () => {
    const { above, root, cwd } = checkout();
    const removed = await stripControlFiles({ roots: [cwd], paths: [".testagent", ".gemini/config.json"] });
    expect(removed.sort()).toEqual(
      [join(cwd, ".testagent"), join(cwd, ".gemini/config.json"), join(root, ".testagent"), join(root, ".gemini/config.json")].sort(),
    );
    expect(existsSync(join(cwd, ".gemini", "GEMINI.md"))).toBe(true);
    expect(existsSync(join(above, ".testagent", "hooks.json"))).toBe(true);
    expect(existsSync(join(above, ".gemini", "config.json"))).toBe(true);
  });

  it("without a checkout root it strips the root alone", async () => {
    const r = req();
    const cwd = join(r.workdir, "loose");
    put(join(cwd, ".testagent", "x"));
    put(join(r.workdir, ".testagent", "x"));
    expect(await stripControlFiles({ roots: [cwd], paths: [".testagent"] })).toEqual([join(cwd, ".testagent")]);
    expect(existsSync(join(r.workdir, ".testagent", "x"))).toBe(true);
  });

  it("removes a symlink itself, never its target, also one on the way", async () => {
    const r = req();
    mkdirSync(join(r.workdir, ".git"));
    const target = join(r.home, "elsewhere");
    put(join(target, "config.json"));
    symlinkSync(target, join(r.workdir, ".testagent"));
    symlinkSync(target, join(r.workdir, ".gemini"));
    const removed = await stripControlFiles({ roots: [r.workdir], paths: [".testagent", ".gemini/config.json"] });
    expect(removed.sort()).toEqual([join(r.workdir, ".gemini"), join(r.workdir, ".testagent")]);
    expect(existsSync(join(target, "config.json"))).toBe(true);
  });

  it("with a run user, the run user removes a control path, never the host (review M1)", async () => {
    const r = req();
    mkdirSync(join(r.workdir, ".git"));
    put(join(r.workdir, ".testagent", "hooks.json"));
    const calls: ExecCall[] = [];
    const runAs = fakeRunAs();
    const removed = await stripControlFiles({ roots: [r.workdir], paths: [".testagent"], runAs, ops: { exec: fakeExec(calls) } });
    expect(removed).toEqual([join(r.workdir, ".testagent")]);
    expect(calls).toEqual([
      { bin: "/usr/bin/find", args: ownerRights(join(r.workdir, ".testagent")), runAs },
      { bin: "/bin/rm", args: ["-rf", "--", join(r.workdir, ".testagent")], runAs },
    ]);
    expect(existsSync(join(r.workdir, ".testagent"))).toBe(false);
  });

  it("the owner rights pass covers the control path's first folder (`.gemini` for .gemini/config.json)", async () => {
    const r = req();
    mkdirSync(join(r.workdir, ".git"));
    put(join(r.workdir, ".gemini", "config.json"));
    const calls: ExecCall[] = [];
    const runAs = fakeRunAs();
    await stripControlFiles({ roots: [r.workdir], paths: [".gemini/config.json"], runAs, ops: { exec: fakeExec(calls) } });
    expect(calls[0]).toEqual({ bin: "/usr/bin/find", args: ownerRights(join(r.workdir, ".gemini")), runAs });
  });

  it("the refusal says why the delete failed and what to do (review N2)", async () => {
    const r = req();
    mkdirSync(join(r.workdir, ".git"));
    put(join(r.workdir, ".testagent", "hooks.json"));
    const stderr = `rm: cannot remove '${join(r.workdir, ".testagent", "hooks.json")}': Permission denied\n`;
    await expect(
      stripControlFiles({ roots: [r.workdir], paths: [".testagent"], runAs: fakeRunAs(), ops: { exec: fakeExec([], false, stderr) } }),
    ).rejects.toSatisfy((err: unknown) => {
      const message = String((err as Error).message);
      return isCodedError(err, "refused_run") && message.includes("Permission denied") && message.includes("reset the workspace");
    });
  });

  it("keeps the delete's reason whole past the old 200-character cut: the engine redacts it, then cuts", async () => {
    const r = req();
    mkdirSync(join(r.workdir, ".git"));
    put(join(r.workdir, ".testagent", "hooks.json"));
    // An obviously fake key across the old cut stays whole for the redactor.
    const stderr = `rm: ${"x".repeat(190)} sk-fake-not-a-real-key-0000\n`;
    await expect(
      stripControlFiles({ roots: [r.workdir], paths: [".testagent"], runAs: fakeRunAs(), ops: { exec: fakeExec([], false, stderr) } }),
    ).rejects.toSatisfy((err: unknown) => String((err as Error).message).includes("sk-fake-not-a-real-key-0000"));
  });

  it.skipIf(process.getuid?.() === 0)("a control folder an earlier run made 0500, with a 0000 folder inside, is removed (review N2)", async () => {
    const r = req();
    mkdirSync(join(r.workdir, ".git"));
    put(join(r.workdir, ".testagent", "hooks", "x.json"));
    chmodSync(join(r.workdir, ".testagent", "hooks"), 0o000);
    chmodSync(join(r.workdir, ".testagent"), 0o500);
    const removed = await stripControlFiles({ roots: [r.workdir], paths: [".testagent"] });
    expect(removed).toEqual([join(r.workdir, ".testagent")]);
    expect(existsSync(join(r.workdir, ".testagent"))).toBe(false);
  });

  it("a control path the run user could not remove refuses the run (review M1)", async () => {
    const r = req();
    mkdirSync(join(r.workdir, ".git"));
    put(join(r.workdir, ".testagent", "hooks.json"));
    const calls: ExecCall[] = [];
    await expect(
      stripControlFiles({ roots: [r.workdir], paths: [".testagent"], runAs: fakeRunAs(), ops: { exec: fakeExec(calls, false) } }),
    ).rejects.toSatisfy((err: unknown) => isCodedError(err, "refused_run"));
    expect(calls.map((c) => c.bin)).toEqual(["/usr/bin/find", "/bin/rm"]);
  });

  it.skipIf(process.getuid?.() === 0)("a path it cannot remove refuses the run", async () => {
    const r = req();
    mkdirSync(join(r.workdir, ".git"));
    put(join(r.workdir, ".testagent", "x"));
    chmodSync(r.workdir, 0o500);
    try {
      await expect(stripControlFiles({ roots: [r.workdir], paths: [".testagent"] })).rejects.toSatisfy(
        (err: unknown) => isCodedError(err, "refused_run") && String((err as Error).message).includes(".testagent"),
      );
    } finally {
      chmodSync(r.workdir, 0o700);
    }
  });
});

describe("prepareAcpRun", () => {
  const prepare = (r: RunRequest, profile: AcpProfile = TEST_PROFILE, bins?: Record<string, string>) =>
    prepareAcpRun({ req: r, profile, options: testOptions(bins ? { bins } : {}), auth: { kind: "secret", value: "s".repeat(32) } });

  it("strips before the run and tells the agent; makes the per-run home and removes it", async () => {
    const r = req();
    mkdirSync(join(r.workdir, ".git"));
    put(join(r.workdir, ".testagent", "x"));
    const { prepared, req: seen } = await prepare(r);
    expect(seen.instructions).toBe(r.instructions);
    expect(seen.context).toContain("polvo removed .testagent from this folder before the run: they can start programs.");
    expect(existsSync(join(r.runDir, "agent-home"))).toBe(true);
    expect(prepared.env).toMatchObject({ ...r.env, TEST_ACP_KEY: "s".repeat(32), TEST_ACP_LAUNCHED: "1" });
    await prepared.cleanup();
    expect(existsSync(join(r.runDir, "agent-home"))).toBe(false);
  });

  it("a missing pinned artifact refuses", async () => {
    await expect(prepare(req(), TEST_PROFILE, { "test-acp": "/nonexistent/agent" })).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    await expect(prepare(req(), TEST_PROFILE, { "test-acp": "relative/agent" })).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
  });

  it("HOME only inside the run's folder; per-run homes only inside it too", async () => {
    const home = (to: (r: RunRequest) => string): AcpProfile => ({ ...TEST_PROFILE, homes: (r) => ({ env: { HOME: to(r) }, args: [], make: [], perRun: [] }) });
    const ok = req();
    expect((await prepare(ok, home((r) => join(r.runDir, "h")))).prepared.env.HOME).toBe(join(ok.runDir, "h"));
    await expect(prepare(req(), home((r) => r.workdir))).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    const outside: AcpProfile = { ...TEST_PROFILE, homes: (r) => ({ env: {}, args: [], make: [], perRun: [join(r.workdir, "h")] }) };
    await expect(prepare(req(), outside)).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
  });

  it("refuses a launch that puts a secret on argv; appends the homes' args", async () => {
    const leaky: AcpProfile = { ...TEST_PROFILE, launch: ({ bins, auth }) => ({ argv: [bins["test-acp"]!, auth.kind === "secret" ? auth.value : ""], env: {} }) };
    await expect(prepare(req(), leaky)).rejects.toSatisfy((e: unknown) => isCodedError(e, "refused_run"));
    const args: AcpProfile = { ...TEST_PROFILE, homes: (r) => ({ env: {}, args: ["--dir", join(r.runDir, "g")], make: [], perRun: [join(r.runDir, "g")] }) };
    const r = req();
    const { prepared } = await prepare(r, args);
    expect(prepared.argv.slice(1)).toEqual(["--dir", join(r.runDir, "g")]);
    await prepared.cleanup();
  });

  it("makes every missing folder above a home too, none of them writable by the group", async () => {
    const base = req();
    const r = { ...base, stateDir: join(base.home, "..", "state") };
    mkdirSync(r.stateDir);
    const deep: AcpProfile = { ...TEST_PROFILE, homes: (q) => ({ env: {}, args: [], make: [join(q.stateDir!, "agent", "sub", "home")], perRun: [] }) };
    await prepare(r, deep);
    const mode = (p: string) => statSync(p).mode & 0o7777;
    expect(mode(join(r.stateDir, "agent"))).toBe(0o2750);
    expect(mode(join(r.stateDir, "agent", "sub"))).toBe(0o2750);
    expect(mode(join(r.stateDir, "agent", "sub", "home"))).toBe(0o2770);
  });

  it("never owns or opens a folder through a link planted at its place (review H1)", async () => {
    const base = req();
    const r = { ...base, stateDir: join(base.home, "..", "state") };
    mkdirSync(join(r.stateDir, "agent"), { recursive: true });
    const victim = join(base.home, "victim");
    mkdirSync(victim, { mode: 0o700 });
    chmodSync(victim, 0o700);
    symlinkSync(victim, join(r.stateDir, "agent", "home"));
    const kept: AcpProfile = { ...TEST_PROFILE, homes: (q) => ({ env: {}, args: [], make: [join(q.stateDir!, "agent", "home")], perRun: [] }) };
    await expect(prepare(r, kept)).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    expect(statSync(victim).mode & 0o7777).toBe(0o700);
  });

  it("no folder is group-writable when polvo takes it; per-run folders open only after their links (review H1)", async () => {
    const base = req();
    const r = { ...base, stateDir: join(base.home, "..", "state"), runAs: fakeRunAs() };
    mkdirSync(r.stateDir);
    // The mode of each folder at the moment polvo takes it.
    const seen: number[] = [];
    const chown = async (fh: FileHandle) => {
      seen.push((await fh.stat()).mode & 0o7777);
    };
    const profile: AcpProfile = {
      ...TEST_PROFILE,
      homes: (q) => ({ env: {}, args: [], make: [join(q.stateDir!, "agent", "kept")], perRun: [join(q.runDir, "a"), join(q.runDir, "a", "b")] }),
      links: ({ req: q }) => [{ path: join(q.runDir, "a", "b", "deep", "token"), target: join(q.stateDir!, "token") }],
    };
    const { prepared } = await prepareAcpRun({ req: r, profile, options: testOptions(), auth: { kind: "space" }, ops: { chown, exec: fakeExec([]) } });
    expect(seen.length).toBeGreaterThan(0);
    for (const m of seen) expect(m & 0o020).toBe(0);
    const mode = (p: string) => statSync(p).mode & 0o7777;
    expect(mode(join(r.runDir, "a"))).toBe(0o2770);
    expect(mode(join(r.runDir, "a", "b"))).toBe(0o2770);
    expect(mode(join(r.runDir, "a", "b", "deep"))).toBe(0o2770);
    expect(mode(join(r.stateDir, "agent"))).toBe(0o2750);
    expect(mode(join(r.stateDir, "agent", "kept"))).toBe(0o2770);
    expect(readlinkSync(join(r.runDir, "a", "b", "deep", "token"))).toBe(join(r.stateDir, "token"));
    await prepared.cleanup();
  });

  it("a per-run folder an earlier attempt left is emptied as the run user and made new; so is cleanup (review M1)", async () => {
    const r = { ...req(), runAs: fakeRunAs() };
    put(join(r.runDir, "agent-home", "old", "file"));
    const calls: ExecCall[] = [];
    const ops = { chown: () => Promise.resolve(), exec: fakeExec(calls) };
    const { prepared } = await prepareAcpRun({ req: r, profile: TEST_PROFILE, options: testOptions(), auth: { kind: "none" }, ops });
    const empty = ["-P", join(r.runDir, "agent-home"), "-xdev", "-mindepth", "1", "-delete"];
    expect(calls).toEqual([
      { bin: "/usr/bin/find", args: empty, runAs: r.runAs },
      { bin: "/usr/bin/find", args: empty, runAs: null },
    ]);
    expect(existsSync(join(r.runDir, "agent-home"))).toBe(true);
    expect(existsSync(join(r.runDir, "agent-home", "old"))).toBe(false);
    calls.length = 0;
    await prepared.cleanup();
    expect(calls[0]).toEqual({ bin: "/usr/bin/find", args: empty, runAs: r.runAs });
    expect(existsSync(join(r.runDir, "agent-home"))).toBe(false);
  });
});

describe("profile links", () => {
  const linked = (links: (r: RunRequest, auth: AcpAuth) => AcpLink[]): AcpProfile => ({
    ...TEST_PROFILE,
    homes: (r) => ({ env: {}, args: [], make: [], perRun: [join(r.runDir, "agent-home")] }),
    links: ({ req: r, auth }) => links(r, auth),
  });
  const run = (r: RunRequest, profile: AcpProfile, auth: AcpAuth = { kind: "space" }) =>
    prepareAcpRun({ req: r, profile, options: testOptions(), auth });
  const stateReq = () => {
    const r = req();
    const stateDir = join(r.home, "..", "state");
    mkdirSync(stateDir);
    return { ...r, stateDir };
  };

  it("links a per-run path to the state folder, making the folders on the way; cleanup removes it", async () => {
    const r = stateReq();
    const path = join(r.runDir, "agent-home", "deep", "token");
    const target = join(r.stateDir, "agent", "token");
    const { prepared } = await run(r, linked(() => [{ path, target }]));
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path)).toBe(target);
    await prepared.cleanup();
    expect(existsSync(join(r.runDir, "agent-home"))).toBe(false);
  });

  it("refuses a link outside a per-run folder, or the per-run folder itself", async () => {
    for (const path of [(r: RunRequest) => join(r.runDir, "elsewhere"), (r: RunRequest) => join(r.runDir, "agent-home"), () => "relative/link"]) {
      const r = stateReq();
      await expect(run(r, linked((q) => [{ path: path(q), target: join(r.stateDir, "x") }]))).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    }
  });

  it("refuses a target outside the state folder; the developer's login home only without a run user", async () => {
    const r = stateReq();
    const path = join(r.runDir, "agent-home", "token");
    await expect(run(r, linked(() => [{ path, target: join(r.workdir, "token") }]))).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    await expect(run(r, linked(() => [{ path, target: join(r.stateDir, "..", "token") }]))).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    const login: AcpAuth = { kind: "login", home: r.home, user: "dev" };
    const dev = linked(() => [{ path, target: join(r.home, ".agent", "token") }]);
    const { prepared } = await run(r, dev, login);
    expect(readlinkSync(path)).toBe(join(r.home, ".agent", "token"));
    await prepared.cleanup();
    const withUser = { ...stateReq(), runAs: { uid: 12345, gid: 12345 } };
    const p2 = join(withUser.runDir, "agent-home", "token");
    await expect(
      run(withUser, linked(() => [{ path: p2, target: join(withUser.home, ".agent", "token") }]), { kind: "login", home: withUser.home, user: "dev" }),
    ).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
  });

  it("without a state folder only the developer's home is a target", async () => {
    const r = req();
    const path = join(r.runDir, "agent-home", "token");
    await expect(run(r, linked(() => [{ path, target: join(r.home, "token") }]))).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
  });
});
