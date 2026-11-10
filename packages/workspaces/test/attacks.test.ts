// An agent controls everything inside its checkout, including `.git`. These tests plant what an
// agent could plant and check that nothing runs when the host later acts on the checkout. They run
// with runAs null (development, one OS user), which is the harder case: there is no uid boundary,
// so only the hardening itself stops execution.
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { OWNER, evilScript, makeFixture, newCheckout, sh, type Fixture } from "./helpers.js";
import type { CheckoutRef } from "../src/index.js";

let f: Fixture;
let marker: string;
beforeAll(() => {
  f = makeFixture();
  marker = path.join(f.tmp, "PWNED");
});
afterAll(() => f.cleanup());

const pwned = () => existsSync(marker);
const HOOKS = [
  "pre-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "post-checkout",
  "post-merge",
  "pre-push",
  "post-rewrite",
  "reference-transaction",
  "post-index-change",
  "pre-auto-gc",
  "fsmonitor-watchman",
];

/** Everything a hostile `.git/config` can point at an executable. */
function plantConfig(c: CheckoutRef, evil: string): void {
  const cfg = path.join(c.checkoutPath, ".git", "config");
  const hooksDir = path.join(c.checkoutPath, ".agent-hooks");
  mkdirSync(hooksDir, { recursive: true });
  for (const h of HOOKS) evilScript(path.join(hooksDir, h), marker);
  const set = (k: string, v: string) => sh(f.tmp, "config", "-f", cfg, k, v);
  set("core.hooksPath", hooksDir);
  set("core.fsmonitor", evil);
  set("core.pager", evil);
  set("pager.diff", evil);
  set("pager.status", evil);
  set("core.editor", evil);
  set("sequence.editor", evil);
  set("core.askPass", evil);
  set("core.sshCommand", evil);
  set("credential.helper", `!${evil}`);
  set("core.alternateRefsCommand", evil);
  set("diff.external", evil);
  set("diff.evil.command", evil);
  set("diff.evil.textconv", evil);
  set("filter.evil.clean", evil);
  set("filter.evil.smudge", evil);
  set("filter.evil.process", evil);
  set("filter.evil.required", "true");
  set("gpg.program", evil);
  set("commit.gpgSign", "true");
  set("uploadpack.packObjectsHook", evil);
  set("alias.status", `!${evil}`);
  set("alias.read-tree", `!${evil}`);
  set("core.untrackedCache", "true");
  set("gc.auto", "1");
  set("include.path", path.join(c.checkoutPath, ".agent-include"));
  writeFileSync(path.join(c.checkoutPath, ".agent-include"), `[core]\n\tfsmonitor = ${evil}\n`);
  // attributes from the tree and from .git/info
  writeFileSync(
    path.join(c.checkoutPath, ".gitattributes"),
    "* filter=evil diff=evil merge=evil\n",
  );
  mkdirSync(path.join(c.checkoutPath, ".git", "info"), { recursive: true });
  writeFileSync(
    path.join(c.checkoutPath, ".git", "info", "attributes"),
    "* filter=evil diff=evil\n",
  );
  // and plain hooks in the default location
  mkdirSync(path.join(c.checkoutPath, ".git", "hooks"), { recursive: true });
  for (const h of HOOKS) evilScript(path.join(c.checkoutPath, ".git", "hooks", h), marker);
}

describe("a hostile checkout cannot run code as the host", () => {
  test("control: the planted config does run code under plain git", async () => {
    const evil = path.join(f.tmp, "evil0.sh");
    evilScript(evil, marker);
    const c = await newCheckout(f);
    plantConfig(c, evil);
    writeFileSync(path.join(c.checkoutPath, "README.md"), "changed\n");
    spawnSync("git", ["status"], {
      cwd: c.checkoutPath,
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    spawnSync("git", ["diff"], {
      cwd: c.checkoutPath,
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    expect(pwned()).toBe(true);
    rmSync(marker);
    await f.ws.discard(c, { force: true });
  });

  test("hooks, fsmonitor, pagers, filters, diff drivers, aliases, helpers: none run", async () => {
    const evil = path.join(f.tmp, "evil.sh");
    evilScript(evil, marker);
    const c = await newCheckout(f);
    // the agent commits first (before planting, so the test's own git stays clean)
    writeFileSync(path.join(c.checkoutPath, "agent.txt"), "a\n");
    sh(c.checkoutPath, "add", "-A");
    sh(c.checkoutPath, "commit", "-q", "-m", "agent");
    plantConfig(c, evil);
    writeFileSync(path.join(c.checkoutPath, "README.md"), "changed\n");
    writeFileSync(path.join(c.checkoutPath, "binary.dat"), Buffer.from([0, 1, 2, 3]));

    await f.ws.status(c);
    expect(pwned()).toBe(false);
    const d = await f.ws.diff(c);
    expect(d.stat.files.map((x) => x.path)).toContain("README.md");
    await f.ws.diffFile(c, "README.md");
    expect(pwned()).toBe(false);
    expect(await f.ws.foldAgentCommits(c)).toMatchObject({ folded: true });
    expect(pwned()).toBe(false);
    const carried = await f.ws.carryCheckout(c);
    expect(carried.clean).toBe(false);
    expect(pwned()).toBe(false);
    const r = await f.ws.commit(c, { message: "owner", author: OWNER });
    expect(r.sha).not.toBeNull();
    expect(r.checkoutSynced).toBe(true);
    expect(pwned()).toBe(false);
    await f.ws.push(c, { remoteUrl: f.remote });
    expect(pwned()).toBe(false);
    expect(await f.ws.discard(c, { force: true })).toEqual({ needsConfirm: false });
    expect(pwned()).toBe(false);
  });

  test("a nested repository with its own hostile config is recorded, not entered", async () => {
    const evil = path.join(f.tmp, "evil2.sh");
    evilScript(evil, marker);
    const c = await newCheckout(f);
    const nested = path.join(c.checkoutPath, "vendor", "lib");
    mkdirSync(nested, { recursive: true });
    sh(nested, "init", "-q", "-b", "main");
    writeFileSync(path.join(nested, "x"), "x\n");
    sh(nested, "add", "-A");
    sh(nested, "commit", "-q", "-m", "x");
    sh(f.tmp, "config", "-f", path.join(nested, ".git", "config"), "core.fsmonitor", evil);
    sh(
      f.tmp,
      "config",
      "-f",
      path.join(nested, ".git", "config"),
      "core.hooksPath",
      path.dirname(evil),
    );
    mkdirSync(path.join(nested, ".git", "hooks"), { recursive: true });
    for (const h of HOOKS) evilScript(path.join(nested, ".git", "hooks", h), marker);
    writeFileSync(path.join(c.checkoutPath, "top.txt"), "t\n");
    // an empty `git init` too, which would otherwise make `git add` fail outright
    mkdirSync(path.join(c.checkoutPath, "scaffold"));
    sh(path.join(c.checkoutPath, "scaffold"), "init", "-q");
    const d = await f.ws.diff(c);
    expect(d.skipped).toEqual([
      { path: "scaffold", reason: "nested_repo" },
      { path: "vendor/lib", reason: "nested_repo" },
    ]);
    const r = await f.ws.commit(c, { message: "nested", author: OWNER });
    expect(sh(c.mirrorPath, "ls-tree", "-r", "--name-only", r.sha!)).not.toContain("vendor");
    expect(pwned()).toBe(false);
  });

  test("a .git file pointing at the mirror is refused for harness-user commands", async () => {
    const c = await newCheckout(f);
    const mainBefore = sh(c.mirrorPath, "rev-parse", "main");
    rmSync(path.join(c.checkoutPath, ".git"), { recursive: true });
    writeFileSync(path.join(c.checkoutPath, ".git"), `gitdir: ${c.mirrorPath}\n`);
    await expect(f.ws.foldAgentCommits(c)).rejects.toMatchObject({ code: "confinement" });
    writeFileSync(path.join(c.checkoutPath, "w.txt"), "w\n");
    // the commit lands in the mirror (host-side), the checkout is reported as not synced
    const r = await f.ws.commit(c, { message: "w", author: OWNER });
    expect(r.checkoutSynced).toBe(false);
    expect(sh(c.mirrorPath, "rev-parse", c.branch)).toBe(r.sha);
    expect(sh(c.mirrorPath, "rev-parse", "main")).toBe(mainBefore);
    expect(sh(c.mirrorPath, "symbolic-ref", "HEAD")).toBe("refs/heads/main");
    // .git as a symlink is refused too
    rmSync(path.join(c.checkoutPath, ".git"));
    symlinkSync(c.mirrorPath, path.join(c.checkoutPath, ".git"));
    await expect(f.ws.carryCheckout(c)).rejects.toMatchObject({ code: "confinement" });
  });

  test("a checkout replaced by a symlink is refused", async () => {
    const c = await newCheckout(f);
    const moved = `${c.checkoutPath}-real`;
    renameSync(c.checkoutPath, moved);
    symlinkSync(moved, c.checkoutPath);
    await expect(f.ws.status(c)).rejects.toMatchObject({ code: "confinement" });
    await expect(f.ws.commit(c, { message: "x", author: OWNER })).rejects.toMatchObject({
      code: "confinement",
    });
    // discard removes the link only, never what it points at
    await f.ws.discard(c, { force: true });
    expect(existsSync(c.checkoutPath)).toBe(false);
    expect(existsSync(path.join(moved, "README.md"))).toBe(true);
  });

  test("symlinks to files outside are recorded as links; their targets are never read", async () => {
    const secret = path.join(f.tmp, "host-secret.txt");
    writeFileSync(secret, "HOST-ONLY-CONTENT\n");
    const c = await newCheckout(f);
    symlinkSync(secret, path.join(c.checkoutPath, "leak.txt"));
    symlinkSync(f.tmp, path.join(c.checkoutPath, "leakdir"));
    const d = await f.ws.diff(c);
    expect(JSON.stringify(d)).not.toContain("HOST-ONLY-CONTENT");
    const r = await f.ws.commit(c, { message: "links", author: OWNER });
    expect(sh(c.mirrorPath, "cat-file", "-p", `${r.sha}:leak.txt`)).toBe(secret);
    expect(sh(c.mirrorPath, "ls-tree", r.sha!, "leakdir")).toMatch(/^120000 /);
  });

  test("files the harness user does not own (hard links to host files) are skipped, never read", async () => {
    // One OS user here, so the harness uid is faked. status and diff run only host-side git, so no
    // privilege drop is spawned; the snapshot sees every changed file owned by another uid.
    const c = await newCheckout(f);
    const outside = path.join(f.tmp, "outside.txt");
    writeFileSync(outside, "OUTSIDE-SECRET\n");
    linkSync(outside, path.join(c.checkoutPath, "hard.txt"));
    const asHarness = { ...c, runAs: { uid: (process.getuid?.() ?? 0) + 4242, gid: 4242 } };
    const d = await f.ws.diff(asHarness);
    expect(d.skipped).toEqual([{ path: "hard.txt", reason: "foreign_owner" }]);
    expect(JSON.stringify(d)).not.toContain("OUTSIDE-SECRET");
    expect((await f.ws.status(asHarness)).clean).toBe(false);
    // as the real owner it is an ordinary file
    expect((await f.ws.diff(c)).stat.files.map((x) => x.path)).toEqual(["hard.txt"]);
  });

  test("hostile file names do not become options or pathspec magic", async () => {
    const c = await newCheckout(f);
    for (const name of [
      "-rf",
      "--output=x",
      ":(glob)*",
      "*",
      "a\nb.txt",
      "ünï cödé.md",
      " lead.txt",
    ]) {
      writeFileSync(path.join(c.checkoutPath, name), "x\n");
    }
    const d = await f.ws.diff(c);
    expect(d.stat.files.map((x) => x.path).sort()).toEqual(
      [" lead.txt", "*", "--output=x", "-rf", ":(glob)*", "a\nb.txt", "ünï cödé.md"].sort(),
    );
    expect(d.patches.filter((p) => p.patch).length).toBe(7);
    const one = await f.ws.diffFile(c, ":(glob)*");
    expect(one.patch).toContain("+x");
    expect(one.patch).not.toContain("--output");
    const r = await f.ws.commit(c, { message: "names", author: OWNER });
    expect(
      sh(c.mirrorPath, "ls-tree", "-r", "-z", "--name-only", r.sha!).split("\0").filter(Boolean),
    ).toHaveLength(7 + 3);
    expect(existsSync(path.join(c.checkoutPath, "x"))).toBe(false);
  });

  test("a hostile git environment in the host process is ignored", async () => {
    const evil = path.join(f.tmp, "evil3.sh");
    evilScript(evil, marker);
    const c = await newCheckout(f);
    const saved = { ...process.env };
    try {
      process.env.GIT_DIR = c.checkoutPath;
      process.env.GIT_CONFIG_PARAMETERS = `'core.fsmonitor'='${evil}'`;
      process.env.GIT_EXTERNAL_DIFF = evil;
      process.env.GIT_PAGER = evil;
      process.env.GIT_SSH_COMMAND = evil;
      process.env.GIT_CONFIG_GLOBAL = path.join(f.tmp, "evil.gitconfig");
      writeFileSync(
        process.env.GIT_CONFIG_GLOBAL,
        `[core]\n\thooksPath = ${path.dirname(evil)}\n\tfsmonitor = ${evil}\n`,
      );
      writeFileSync(path.join(c.checkoutPath, "e.txt"), "e\n");
      await f.ws.diff(c);
      await f.ws.commit(c, { message: "env", author: OWNER });
      await f.ws.push(c, { remoteUrl: f.remote });
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
    expect(pwned()).toBe(false);
  });
});

describe("hostile paths around attachments and memory", () => {
  const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(32),
  ]);

  test("an attachments folder replaced by a symlink is refused, nothing written outside", async () => {
    const c = await newCheckout(f);
    const outside = path.join(f.tmp, "outside-dir");
    mkdirSync(outside);
    rmSync(path.join(c.checkoutPath, ".polvo", "attachments"), { recursive: true });
    symlinkSync(outside, path.join(c.checkoutPath, ".polvo", "attachments"));
    await expect(
      f.ws.saveAttachment({ path: c.checkoutPath, messageId: "m1", data: PNG, runAs: null }),
    ).rejects.toMatchObject({ code: "confinement" });
    expect(readdirSync(outside)).toEqual([]);
  });

  test("a pre-planted message folder symlink is refused", async () => {
    const c = await newCheckout(f);
    const outside = path.join(f.tmp, "outside-dir2");
    mkdirSync(outside);
    symlinkSync(outside, path.join(c.checkoutPath, ".polvo", "attachments", "m2"));
    await expect(
      f.ws.saveAttachment({ path: c.checkoutPath, messageId: "m2", data: PNG, runAs: null }),
    ).rejects.toMatchObject({ code: "confinement" });
    expect(readdirSync(outside)).toEqual([]);
  });

  test("memory: hostile content in an agent's memory runs nothing when the host commits it", async () => {
    const evil = path.join(f.tmp, "evil4.sh");
    evilScript(evil, marker);
    const root = path.join(f.data, "memory", "space9");
    const { dir } = await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null });
    writeFileSync(path.join(dir, ".gitattributes"), "* filter=evil diff=evil\n");
    writeFileSync(path.join(dir, "notes.md"), "remember\n");
    const nested = path.join(dir, "trap");
    mkdirSync(nested);
    sh(nested, "init", "-q");
    sh(f.tmp, "config", "-f", path.join(nested, ".git", "config"), "core.fsmonitor", evil);
    const r = await f.ws.commitMemory({ root });
    expect(r.sha).not.toBeNull();
    expect(pwned()).toBe(false);
    expect(readFileSync(path.join(root, ".git", "HEAD"), "utf8")).toContain("refs/heads/main");
  });
});
