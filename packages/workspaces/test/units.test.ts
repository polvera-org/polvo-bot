import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import path from "node:path";

import { createMemoryLogger } from "@polvo/kernel/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  CheckoutLocks,
  KeyedMutex,
  assertPushable,
  assertRemoteBranch,
  attachmentFileName,
  attachmentPromptLine,
  buildGitEnv,
  ciConfigPaths,
  classifyRemoteUrl,
  foldName,
  hasGitSegment,
  isGitName,
  isSensitiveDir,
  isSensitivePath,
  makeSlug,
  parseGithubRemote,
  pushFailureDetail,
  pushFailureHint,
  pushRefspec,
  remoteFailureCause,
  slugify,
  sniffImage,
  stripUserInfo,
} from "../src/index.js";
import { SAFE_PATH, assertRunAs, git, gitFailureDetail, hostGit, uploadPackFor } from "../src/proc.js";
import { makeFixture, newCheckout, sh, type Fixture } from "./helpers.js";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(16),
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const GIF = Buffer.from("GIF89a....", "latin1");
const WEBP = Buffer.concat([
  Buffer.from("RIFF", "latin1"),
  Buffer.alloc(4),
  Buffer.from("WEBPVP8 ", "latin1"),
]);

describe("pure helpers", () => {
  test("a run user is refused before anything starts unless both ids are non-negative integers", () => {
    expect(() => assertRunAs({ uid: 1001, gid: 2001 })).not.toThrow();
    expect(() => assertRunAs(null)).not.toThrow();
    expect(() => assertRunAs({ uid: -1, gid: 0 })).toThrow(/invalid runAs/);
    expect(() => assertRunAs({ uid: 1.5, gid: 0 })).toThrow(/invalid runAs/);
  });

  test("git env is built from scratch with hooks, fsmonitor and protocols off", () => {
    const env = buildGitEnv({ safeDirs: ["/a"], protocols: ["https"] });
    const cfg = Object.fromEntries(
      Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i): [string, string | undefined] => [
        env[`GIT_CONFIG_KEY_${i}`] ?? "",
        env[`GIT_CONFIG_VALUE_${i}`],
      ]),
    );
    expect(cfg).toMatchObject({
      "safe.directory": "/a",
      "protocol.allow": "never",
      "protocol.https.allow": "always",
      "protocol.file.allow": "never",
      "protocol.ext.allow": "never",
      "core.hooksPath": "/dev/null",
      "core.fsmonitor": "false",
      "credential.helper": "",
      "gc.auto": "0",
    });
    expect(env).toMatchObject({
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    });
    expect(env.HOME).toBe("/nonexistent");
    expect(Object.keys(env).some((k) => k === "GIT_DIR" || k === "GIT_WORK_TREE")).toBe(false);
  });

  test("upload-pack trusts exactly the given paths, read back by sh as single words", () => {
    // git runs the value with `sh -c`, appending the source path. Swap `git` for printf to see the
    // argv upload-pack would get, with paths an owner's folder name could hold.
    const odd = '/data/it\'s a $HOME `x` "q"\nrepo=1.git';
    const value = uploadPackFor(["/data/repos/m.git", odd]);
    expect(value.startsWith("--upload-pack=git -c ")).toBe(true);
    expect(value.endsWith(" upload-pack")).toBe(true);
    const cmd = value.slice("--upload-pack=git".length);
    const argv = execFileSync("/bin/sh", ["-c", `printf '%s\\0' ${cmd} "$@"`, "sh", "/src"], {
      encoding: "utf8",
    }).split("\0");
    expect(argv.slice(0, -1)).toEqual([
      "-c",
      "safe.directory=/data/repos/m.git",
      "-c",
      `safe.directory=${odd}`,
      "upload-pack",
      "/src",
    ]);
  });

  test("slugs", () => {
    expect(slugify("Fix the Typo in README!")).toBe("fix-the-typo-in-readme");
    expect(slugify("Ação rápida")).toBe("acao-rapida");
    expect(slugify("---")).toBe("task");
    expect(makeSlug("Hello world")).toMatch(/^hello-world-[0-9a-f]{6}$/);
  });

  test("sensitive and CI paths", () => {
    for (const p of [
      ".env",
      "a/.env.local",
      "k/server.pem",
      "id_ed25519",
      ".netrc",
      "credentials.json",
    ]) {
      expect(isSensitivePath(p)).toBe(true);
    }
    expect(isSensitivePath("src/env.ts")).toBe(false);
    // the same names in other spellings: case, Unicode form, trailing dot or space, ignorables
    for (const p of [
      ".ENV",
      "a/.Env.local",
      "k/SERVER.PEM",
      "k/server.pem.",
      "k/server.pem ",
      "k/ser\u0301ver.key",
      ".SSH/id",
      ".ssh./id",
      ".AWS/credentials.ts",
      "ID_RSA",
    ]) {
      expect(isSensitivePath(p), p).toBe(true);
    }
    expect(isSensitivePath(".gitignore")).toBe(false);
    expect(isSensitivePath(".github/x.yml")).toBe(false);
    // a folder: the sensitive folder itself, anything under it, or a secret-looking name
    for (const p of ["/home/p/.ssh", "/home/p/.SSH.", "/home/p/.gnupg/private", "/home/p/.aws", "/x/.env.d", "/x/credentials", "/x/credentials/sub"]) {
      expect(isSensitiveDir(p), p).toBe(true);
    }
    for (const p of ["/", "/home/p", "/home/p/.config", "/home/p/work/ssh", "/home/p/aws-notes"]) {
      expect(isSensitiveDir(p), p).toBe(false);
    }
    expect(foldName("Caf\u0065\u0301. ")).toBe(foldName("Caf\u00e9"));
    expect(isGitName(".GIT ")).toBe(true);
    expect(isGitName("git")).toBe(false);
    expect(hasGitSegment("a/.Git/b")).toBe(true);
    expect(
      ciConfigPaths([".github/workflows/x.yml", "src/a.ts", ".gitlab-ci.yml", "Jenkinsfile"]),
    ).toEqual([".github/workflows/x.yml", ".gitlab-ci.yml", "Jenkinsfile"]);
  });

  test("push guards", () => {
    expect(pushRefspec("agent/fix-abc123")).toBe(
      "refs/heads/agent/fix-abc123:refs/heads/agent/fix-abc123",
    );
    for (const b of [
      "main",
      "+agent/x",
      "agent/x:refs/heads/main",
      "agent/",
      "agent/a/b",
      "refs/heads/agent/x",
    ]) {
      expect(() => assertPushable(b)).toThrow();
    }
    expect(() => assertPushable("agent/x", "agent/x")).toThrow();
  });

  test("a failed push says why: remote lines, rejected refs, the final error", () => {
    const stderr = [
      "remote: error: GH007: Your push would publish a private email address.",
      "remote: You can make your email public or disable this protection.",
      "To https://x-access-token:ghp_secret@github.com/o/r.git",
      "error: failed to push some refs to 'https://x-access-token:ghp_secret@github.com/o/r.git'",
    ].join("\n");
    const stdout =
      "To https://github.com/o/r.git\n!\trefs/heads/agent/a:refs/heads/polvo/a\t[remote rejected] (push declined due to email privacy restrictions)\nDone\n";
    const d = pushFailureDetail(stdout, stderr);
    expect(d).toContain("GH007");
    expect(d).toContain("[remote rejected] (push declined due to email privacy restrictions)");
    expect(d).toContain("error: failed to push some refs to 'https://github.com/o/r.git'");
    expect(d).not.toContain("ghp_secret");
    expect(d).not.toContain("x-access-token");

    const nonFf = pushFailureDetail(
      "!\trefs/heads/agent/a:refs/heads/agent/a\t[rejected] (fetch first)\nDone\n",
      "error: failed to push some refs to 'https://github.com/o/r.git'\n",
    );
    expect(nonFf).toMatch(
      /^refs\/heads\/agent\/a:refs\/heads\/agent\/a \[rejected\] \(fetch first\) \| error:/,
    );

    expect(pushFailureDetail("", `remote: ${"x".repeat(1000)}`).length).toBeLessThanOrEqual(400);
  });

  test("a push GitHub refused for the workflow scope says to sync the folder first", () => {
    const stdout =
      "To https://github.com/o/r.git\n!\trefs/heads/agent/a:refs/heads/polvo/a\t[remote rejected] (refusing to allow a Personal Access Token to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)\nDone\n";
    expect(pushFailureHint(stdout)).toMatch(
      /Sync the folder with its base first \(Fetch and sync\)/,
    );
    expect(pushFailureHint("! [rejected] (fetch first)")).toBeNull();
    expect(
      pushFailureHint("remote: GH007: Your push would publish a private email address."),
    ).toBeNull();
  });

  test("a failed fetch or clone is named by its cause, in a few plain words (#227)", () => {
    const failed = (detail: string) => `git fetch failed (exit 128): ${detail}`;
    expect(
      remoteFailureCause(
        failed(
          "fatal: could not read Username for 'https://github.com/o/r.git': terminal prompts disabled",
        ),
      ),
    ).toBe("the remote asked for a login polvo does not have (the repository is private or does not exist)");
    for (const text of [
      "remote: Invalid username or password. fatal: Authentication failed for 'https://github.com/o/r.git/'",
      "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403",
      "git@github.com: Permission denied (publickey). fatal: Could not read from remote repository.",
    ])
      expect(remoteFailureCause(failed(text))).toBe("the remote refused polvo's login");
    for (const text of [
      "remote: Repository not found. fatal: repository 'https://github.com/o/r.git/' not found",
      "fatal: '/srv/gone' does not appear to be a git repository fatal: Could not read from remote repository.",
      "fatal: unable to access 'https://example.com/r.git/': The requested URL returned error: 404",
    ])
      expect(remoteFailureCause(failed(text))).toBe("the repository was not found");
    for (const text of [
      "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com",
      "fatal: unable to access 'https://nohost.invalid/x.git/': CONNECT tunnel failed, response 502",
      "ssh: connect to host github.com port 22: Connection refused",
      "\ntimed out after 300000ms",
    ])
      expect(remoteFailureCause(failed(text))).toBe("polvo could not reach the remote");
    expect(remoteFailureCause(failed("fatal: bad object deadbeef"))).toBeNull();
    expect(remoteFailureCause("")).toBeNull();
  });

  test("git's failure detail keeps the line that says why, not the hint every remote failure ends with", () => {
    const missing =
      "fatal: '/srv/gone' does not appear to be a git repository\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n";
    expect(gitFailureDetail(missing)).toBe(
      "fatal: '/srv/gone' does not appear to be a git repository fatal: Could not read from remote repository.",
    );
    expect(remoteFailureCause(gitFailureDetail(missing))).toBe("the repository was not found");
    expect(gitFailureDetail("a\nb\nc\nd\n")).toBe("b c d");
    expect(gitFailureDetail("x".repeat(500))).toHaveLength(400);
  });

  test("a push may land on a polvo/* name, never on anything else", () => {
    expect(pushRefspec("agent/fix-abc123", "main", "polvo/fix-login")).toBe(
      "refs/heads/agent/fix-abc123:refs/heads/polvo/fix-login",
    );
    for (const to of [
      "main",
      "dev",
      "polvo/",
      "polvo/a/b",
      "polvo/Fix",
      "polvo/x:refs/heads/main",
      "+polvo/x",
      "refs/heads/polvo/x",
      `polvo/${"a".repeat(60)}`,
    ])
      expect(() => pushRefspec("agent/fix-abc123", "main", to)).toThrow();
    expect(() => assertRemoteBranch("polvo/x", "polvo/x")).toThrow();
    // The local name is still checked: a polvo/* name never makes another local branch pushable.
    expect(() => pushRefspec("main", "dev", "polvo/x")).toThrow();
  });

  test("remote URLs", () => {
    expect(classifyRemoteUrl("https://github.com/a/b.git", { allowLocal: false })).toBe("https");
    expect(classifyRemoteUrl("git@github.com:a/b.git", { allowLocal: false })).toBe("ssh");
    expect(classifyRemoteUrl("ssh://git@host:22/a/b.git", { allowLocal: false })).toBe("ssh");
    expect(classifyRemoteUrl("/srv/x.git", { allowLocal: true })).toBe("file");
    for (const u of [
      "/srv/x.git",
      "file:///x",
      "ext::sh -c id",
      "-uexploit",
      "http://h/x",
      "https://u:p@h/x",
      "fd::3",
      "",
    ]) {
      expect(() => classifyRemoteUrl(u, { allowLocal: false })).toThrow();
    }
    expect(stripUserInfo("https://user:tok@github.com/a/b.git")).toBe("https://github.com/a/b.git");
    expect(stripUserInfo("git@github.com:a/b.git")).toBe("git@github.com:a/b.git");
    expect(parseGithubRemote("https://github.com/acme/app.git")).toEqual({
      owner: "acme",
      repo: "app",
    });
    expect(parseGithubRemote("git@github.com:acme/app.git")).toEqual({
      owner: "acme",
      repo: "app",
    });
    expect(parseGithubRemote("ssh://git@github.com/acme/app")).toEqual({
      owner: "acme",
      repo: "app",
    });
    expect(parseGithubRemote("https://gitlab.com/acme/app.git")).toBeNull();
  });

  test("image sniffing", () => {
    expect(sniffImage(PNG)?.ext).toBe("png");
    expect(sniffImage(JPEG)?.ext).toBe("jpg");
    expect(sniffImage(GIF)?.ext).toBe("gif");
    expect(sniffImage(WEBP)?.ext).toBe("webp");
    expect(sniffImage(Buffer.from("<svg></svg>"))).toBeNull();
    expect(attachmentPromptLine([".polvo/attachments/m/1.png"])).toContain(
      ".polvo/attachments/m/1.png",
    );
    expect(attachmentPromptLine([])).toBe("");
  });
});

describe("locks", () => {
  test("keyed mutex is FIFO per key and independent across keys", async () => {
    const m = new KeyedMutex();
    const order: string[] = [];
    const slow = (tag: string, ms: number) =>
      m.run("k", async () => {
        order.push(`${tag}+`);
        await new Promise((r) => setTimeout(r, ms));
        order.push(`${tag}-`);
      });
    await Promise.all([
      slow("a", 20),
      slow("b", 1),
      m.run("other", () => {
        order.push("o");
        return Promise.resolve();
      }),
    ]);
    expect(order.indexOf("a-")).toBeLessThan(order.indexOf("b+"));
    expect(order.indexOf("o")).toBeLessThan(order.indexOf("a-"));
    expect(m.isLocked("k")).toBe(false);
  });

  test("checkout lock: actions refuse during a run, a run waits for an action", async () => {
    const l = new CheckoutLocks();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const action = l.action("c", () => gate);
    let runStarted = false;
    const run = l.acquireRun("c").then((r) => {
      runStarted = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(runStarted).toBe(false);
    await expect(l.action("c", () => Promise.resolve(1))).rejects.toMatchObject({ code: "busy" });
    release();
    await action;
    const rel = await run;
    expect(runStarted).toBe(true);
    rel();
    rel();
    expect(l.isRunning("c")).toBe(false);
    expect(await l.action("c", () => Promise.resolve(2))).toBe(2);
  });
});

describe("memory and attachments", () => {
  let f: Fixture;
  beforeAll(() => {
    f = makeFixture();
  });
  afterAll(() => f.cleanup());

  test("memory lives outside checkouts, is linked in, and gets history", async () => {
    const root = path.join(f.data, "memory", "space1");
    const { dir } = await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null });
    expect(dir).toBe(path.join(root, "ada"));
    expect(statSync(path.join(root, ".git")).mode & 0o777).toBe(0o700);
    expect(await f.ws.commitMemory({ root })).toMatchObject({ sha: null, files: [] });

    const c = await newCheckout(f, { memory: { agentSlug: "ada", dir } });
    const link = path.join(c.checkoutPath, ".polvo", "memory", "ada");
    expect(readlinkSync(link)).toBe(dir);
    // the agent writes through the link
    writeFileSync(path.join(link, "notes.md"), "the owner prefers tabs\n");
    const one = await f.ws.commitMemory({ root, message: "run 1" });
    expect(one.files).toEqual(["ada/notes.md"]);
    // memory never shows up in the session diff
    expect((await f.ws.diff(c)).stat.files).toEqual([]);
    writeFileSync(path.join(dir, "notes.md"), "the owner prefers spaces\n");
    const two = await f.ws.commitMemory({ root, message: "run 2" });
    expect(sh(root, "rev-parse", `${two.sha}^`)).toBe(one.sha);
    expect(sh(root, "log", "--format=%s")).toBe("run 2\nrun 1");
    // ensureMemory is idempotent and a second agent gets its own folder
    await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null });
    const kepler = await f.ws.ensureMemory({ root, agentSlug: "kepler", gid: null });
    expect(existsSync(kepler.dir)).toBe(true);
    await expect(f.ws.ensureMemory({ root, agentSlug: "../x", gid: null })).rejects.toMatchObject({
      code: "config",
    });
  });

  test("the space's shared folder sits beside the agents', is linked in, and is committed", async () => {
    const root = path.join(f.data, "memory", "space2");
    const { dir, knowledgeDir } = await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null });
    expect(knowledgeDir).toBe(path.join(root, "_shared"));
    expect(statSync(knowledgeDir).isDirectory()).toBe(true);
    // a second agent of the space gets the same shared folder
    expect((await f.ws.ensureMemory({ root, agentSlug: "kepler", gid: null })).knowledgeDir).toBe(
      knowledgeDir,
    );
    const c = await newCheckout(f, { memory: { agentSlug: "ada", dir, knowledgeDir } });
    const link = path.join(c.checkoutPath, ".polvo", "memory", "_shared");
    expect(readlinkSync(link)).toBe(knowledgeDir);
    writeFileSync(path.join(link, "INDEX.md"), "- deploy.md: how the box is deployed\n");
    writeFileSync(path.join(dir, "MEMORY.md"), "# Memory\n");
    const one = await f.ws.commitMemory({ root, message: "run 1" });
    expect(one.files.sort()).toEqual(["_shared/INDEX.md", "ada/MEMORY.md"]);
    // without a shared folder given, none is linked
    const scratch = path.join(f.data, "scratch", "space2", "chat1");
    await f.ws.createScratch({ path: scratch, gid: null, memory: { agentSlug: "ada", dir } });
    expect(existsSync(path.join(scratch, ".polvo", "memory", "_shared"))).toBe(false);
    await f.ws.linkMemory({ path: scratch, agentSlug: "ada", memoryDir: dir, knowledgeDir, runAs: null });
    expect(readlinkSync(path.join(scratch, ".polvo", "memory", "_shared"))).toBe(knowledgeDir);
  });

  test("an agent's folder always has a MEMORY.md: an empty seed that no commit takes on its own", async () => {
    const root = path.join(f.data, "memory", "space4");
    const { dir, knowledgeDir } = await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null });
    const hub = path.join(dir, "MEMORY.md");
    expect(readFileSync(hub, "utf8")).toBe("");
    // The shared folder gets no INDEX.md.
    expect(existsSync(path.join(knowledgeDir, "INDEX.md"))).toBe(false);
    // Nothing but the seed: no commit, whole root or the run's folders.
    expect(await f.ws.commitMemory({ root, folders: ["ada", "_shared"] })).toMatchObject({ sha: null, files: [] });
    expect(await f.ws.commitMemory({ root })).toMatchObject({ sha: null, files: [] });
    // Another file is committed, the empty seed still is not.
    writeFileSync(path.join(dir, "notes.md"), "- tabs\n");
    expect((await f.ws.commitMemory({ root, folders: ["ada"] })).files).toEqual(["ada/notes.md"]);
    // Once written, it is committed; emptied later, that is a change too.
    writeFileSync(hub, "# Memory\n");
    expect((await f.ws.commitMemory({ root, folders: ["ada"] })).files).toEqual(["ada/MEMORY.md"]);
    writeFileSync(hub, "");
    expect((await f.ws.commitMemory({ root, folders: ["ada"] })).files).toEqual(["ada/MEMORY.md"]);
    // Never overwritten, and a link in its place is left as it is, never followed.
    writeFileSync(hub, "# Memory\n- mine\n");
    await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null });
    expect(readFileSync(hub, "utf8")).toBe("# Memory\n- mine\n");
    const kepler = (await f.ws.ensureMemory({ root, agentSlug: "kepler", gid: null })).dir;
    rmSync(path.join(kepler, "MEMORY.md"));
    const target = path.join(f.tmp, "seed-target.md");
    symlinkSync(target, path.join(kepler, "MEMORY.md"));
    await f.ws.ensureMemory({ root, agentSlug: "kepler", gid: null });
    expect(lstatSync(path.join(kepler, "MEMORY.md")).isSymbolicLink()).toBe(true);
    expect(existsSync(target)).toBe(false);
  });

  // root writes into a 0555 folder anyway.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a seed that cannot be written is logged, and ensureMemory still resolves",
    async () => {
      const log = createMemoryLogger();
      const g = makeFixture({ ws: { log } });
      try {
        const root = path.join(g.data, "memory", "space5");
        const { dir } = await g.ws.ensureMemory({ root, agentSlug: "ada", gid: null });
        rmSync(path.join(dir, "MEMORY.md"));
        chmodSync(dir, 0o555);
        try {
          await expect(g.ws.ensureMemory({ root, agentSlug: "ada", gid: null })).resolves.toMatchObject({ dir });
          expect(existsSync(path.join(dir, "MEMORY.md"))).toBe(false);
          const line = log.entries.find((e) => e.msg === "could not seed MEMORY.md; the run goes on");
          expect(line).toMatchObject({ level: "warn", data: { dir } });
          expect(line?.data.err).toBeInstanceOf(Error);
        } finally {
          chmodSync(dir, 0o755);
        }
      } finally {
        g.cleanup();
      }
    },
  );

  test("a link in place of the shared folder is refused", async () => {
    const root = path.join(f.data, "memory", "space3");
    await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null });
    rmSync(path.join(root, "_shared"), { recursive: true });
    symlinkSync(f.data, path.join(root, "_shared"));
    await expect(f.ws.ensureMemory({ root, agentSlug: "ada", gid: null })).rejects.toMatchObject({
      code: "confinement",
    });
  });

  test("relinking memory into a carried checkout or scratch folder", async () => {
    const root = path.join(f.data, "memory", "space1");
    const { dir } = await f.ws.ensureMemory({ root, agentSlug: "nova", gid: null });
    const p = path.join(f.data, "scratch", "space1", "chat9");
    await f.ws.createScratch({ path: p, gid: null, memory: { agentSlug: "nova", dir } });
    expect(readlinkSync(path.join(p, ".polvo", "memory", "nova"))).toBe(dir);
    await f.ws.linkMemory({ path: p, agentSlug: "nova", memoryDir: dir, runAs: null });
    expect(readlinkSync(path.join(p, ".polvo", "memory", "nova"))).toBe(dir);
  });

  test("attachments: any type, by name, original bytes, excluded from git", async () => {
    const c = await newCheckout(f);
    const id = "0f9c4c1e-5b0a-4c55-9a51-3b0d7e1a2b3c";
    // Bytes no sniffer knows, with a NUL, and an extensionless name.
    const blob = Buffer.from([0x00, 0xff, 0x10, 0x80, 0x7f, 0x00, 0x01]);
    let opened = 0;
    const open = () => {
      opened++;
      return Promise.resolve(Readable.from([blob.subarray(0, 3), blob.subarray(3)]));
    };
    const saved = await f.ws.saveAttachment({
      path: c.checkoutPath,
      id,
      name: "raw-dump",
      bytes: blob.length,
      open,
      runAs: null,
    });
    expect(saved).toEqual({ relPath: `.polvo/attachments/${id}/raw-dump`, written: true });
    expect(readFileSync(path.join(c.checkoutPath, saved.relPath)).equals(blob)).toBe(true);
    // Already there at that size: kept, nothing read again.
    const again = await f.ws.saveAttachment({
      path: c.checkoutPath,
      id,
      name: "raw-dump",
      bytes: blob.length,
      open,
      runAs: null,
    });
    expect(again).toEqual({ relPath: saved.relPath, written: false });
    expect(opened).toBe(1);
    // A cut-short copy (another size) is written again, whole.
    writeFileSync(path.join(c.checkoutPath, saved.relPath), blob.subarray(0, 2));
    const fixed = await f.ws.saveAttachment({
      path: c.checkoutPath,
      id,
      name: "raw-dump",
      bytes: blob.length,
      open,
      runAs: null,
    });
    expect(fixed.written).toBe(true);
    expect(readFileSync(path.join(c.checkoutPath, saved.relPath)).equals(blob)).toBe(true);
    // An empty file is a file.
    const empty = await f.ws.saveAttachment({
      path: c.checkoutPath,
      id: "1f9c4c1e-5b0a-4c55-9a51-3b0d7e1a2b3c",
      name: "empty.bin",
      bytes: 0,
      open: () => Promise.resolve(Readable.from([])),
      runAs: null,
    });
    expect(readFileSync(path.join(c.checkoutPath, empty.relPath)).length).toBe(0);
    await expect(
      f.ws.saveAttachment({
        path: c.checkoutPath,
        id: "../../x",
        name: "x",
        bytes: 1,
        open,
        runAs: null,
      }),
    ).rejects.toMatchObject({ code: "config" });
    expect(sh(c.checkoutPath, "status", "--porcelain")).toBe("");
    expect(await f.ws.isClean(c)).toBe(true);
  });

  test("attachment file names: one safe segment, at most 200 bytes, extension kept", () => {
    expect(attachmentFileName("../../etc/passwd")).toBe("passwd");
    expect(attachmentFileName(".env")).toBe("env");
    expect(attachmentFileName("")).toBe("file");
    expect(attachmentFileName("a\u202Eb.txt")).toBe("ab.txt");
    const long = `${"é".repeat(150)}.tar.gz`;
    const cut = attachmentFileName(long);
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(200);
    expect(cut.endsWith(".gz")).toBe(true);
    expect(cut.startsWith("é")).toBe(true);
  });
});

describe("credentials", () => {
  test("a token reaches git only through a temporary askpass helper", async () => {
    const { withRemoteEnv } = await import("../src/remote.js");
    const { spawnSync } = await import("node:child_process");
    let helper = "";
    await withRemoteEnv(
      "https://github.com/acme/app.git",
      { kind: "token", username: "x-access-token", token: "tok-123" },
      { allowLocal: false },
      (env, protocols) => {
        expect(protocols).toEqual(["https"]);
        helper = env.GIT_ASKPASS!;
        expect(readFileSync(helper, "utf8")).not.toContain("tok-123");
        expect(statSync(path.dirname(helper)).mode & 0o077).toBe(0);
        const run = (prompt: string) =>
          spawnSync(helper, [prompt], {
            env: { ...env, PATH: "/usr/bin:/bin" },
            encoding: "utf8",
          }).stdout.trim();
        expect(run("Username for 'https://github.com': ")).toBe("x-access-token");
        expect(run("Password for 'https://x-access-token@github.com': ")).toBe("tok-123");
        return Promise.resolve();
      },
    );
    expect(existsSync(helper)).toBe(false);
  });

  test("an ssh key goes to a 0600 temp file, with host keys pinned", async () => {
    const { withRemoteEnv } = await import("../src/remote.js");
    let keyDir = "";
    await withRemoteEnv(
      "git@github.com:acme/app.git",
      { kind: "ssh_key", privateKey: "KEY", knownHosts: "github.com ssh-ed25519 AAAA" },
      { allowLocal: false },
      (env) => {
        const cmd = env.GIT_SSH_COMMAND!;
        expect(cmd).toContain("-F /dev/null");
        expect(cmd).toContain("StrictHostKeyChecking=yes");
        expect(cmd).not.toContain("KEY");
        const key = /-i '([^']+)'/.exec(cmd)![1]!;
        keyDir = path.dirname(key);
        expect(statSync(key).mode & 0o777).toBe(0o600);
        return Promise.resolve();
      },
    );
    expect(existsSync(keyDir)).toBe(false);
    await expect(
      withRemoteEnv(
        "git@github.com:a/b.git",
        { kind: "ssh_key", privateKey: "K" },
        { allowLocal: false },
        () => Promise.resolve(),
      ),
    ).rejects.toMatchObject({ code: "config" });
    await expect(
      withRemoteEnv(
        "git@github.com:a/b.git",
        { kind: "token", username: "u", token: "t" },
        { allowLocal: false },
        () => Promise.resolve(),
      ),
    ).rejects.toMatchObject({ code: "config" });
  });
});

/** True while `pid` runs. A zombie waiting for its parent counts as gone (Linux reads its state). */
function running(pid: number): boolean {
  if (existsSync("/proc/self/stat")) {
    let stat: string;
    try {
      stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    } catch {
      // ignore: no such process
      return false;
    }
    return stat.charAt(stat.lastIndexOf(")") + 2) !== "Z";
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ignore: no such process
    return false;
  }
}

describe("processes", () => {
  test.skipIf(process.platform === "win32")(
    "a git child that leaves a background process has it killed at exit (its whole group)",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "polvo-group-"));
      try {
        const pidFile = path.join(dir, "pid");
        // A shell alias: git starts sh, which leaves `sleep` running and exits at once.
        const alias = `alias.linger=!sleep 30 >/dev/null 2>&1 & echo $! > '${pidFile}'`;
        const r = await git(["-c", alias, "linger"], { cwd: dir });
        expect(r.code).toBe(0);
        const pid = Number(readFileSync(pidFile, "utf8").trim());
        expect(pid).toBeGreaterThan(0);
        const until = Date.now() + 2000;
        while (running(pid) && Date.now() < until) await new Promise((res) => setTimeout(res, 20));
        expect(running(pid)).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("hostGit finds git on the host's PATH even when that PATH reaches into HOME", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "polvo-home-"));
    try {
      mkdirSync(path.join(home, "bin"));
      // The launcher refuses a bare program name here (it could be one a run planted in HOME).
      const r = await hostGit(home, ["--version"], { home, path: `${home}/bin:${SAFE_PATH}` });
      expect(r.stdout).toMatch(/^git version /);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
