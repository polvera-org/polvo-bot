// The harness CLI installer against a fake download server on loopback: the signed Claude
// manifest (a throwaway gpg key made here), the pinned Cursor hash, the atomic switch, one install
// at a time, and every failure leaving the previous version current. The CLIs are shell scripts
// that print their version. Needs `gpg` and `gpgv` on the machine for the Claude cases.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";

import { execCapture } from "@polvo/kernel/harness";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { fetchBytes, fetchToFile } from "../../src/harness-install/fetch.js";
import {
  claudeRecipe,
  createHarnessInstaller,
  cursorRecipe,
  dearmor,
  hostArch,
} from "../../src/harness-install/index.js";
import type { HarnessRecipe } from "../../src/harness-install/index.js";

const has = (bin: string): boolean => {
  try {
    execFileSync(bin, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const GPG = has("gpg") && has("gpgv");
const arch = hostArch() ?? "x64";
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const script = (out: string) => Buffer.from(`#!/bin/sh\necho "${out}"\n`);

// ── The fake download server ─────────────────────────────────────────────────────────────────
const files = new Map<string, Buffer | number>();
const hits = new Map<string, number>();
let server: Server;
let base = "";
/** Requests to this path wait until `release()`. */
let holdPath: string | null = null;
let release: () => void = () => undefined;
/** Path -> where it redirects (302). */
const redirects = new Map<string, string>();
/** Paths served without content-length, in small chunks. */
const chunked = new Set<string>();

beforeAll(async () => {
  server = createServer((req, res) => {
    const p = req.url ?? "";
    hits.set(p, (hits.get(p) ?? 0) + 1);
    const send = () => {
      const to = redirects.get(p);
      if (to) {
        res.writeHead(302, { location: to }).end();
        return;
      }
      const f = files.get(p);
      if (f === undefined || typeof f === "number") {
        res.writeHead(typeof f === "number" ? f : 404).end();
        return;
      }
      if (chunked.has(p)) {
        res.writeHead(200);
        for (let i = 0; i < f.length; i += 16) res.write(f.subarray(i, i + 16));
        res.end();
        return;
      }
      res.writeHead(200, { "content-length": String(f.length) }).end(f);
    };
    if (p === holdPath) {
      new Promise<void>((r) => (release = r)).then(send, send);
      return;
    }
    send();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

// ── A signing key of our own ─────────────────────────────────────────────────────────────────
let gnupg = "";
let key = { publicKey: "", fingerprint: "" };
let otherKey = { publicKey: "", fingerprint: "" };
const gpg = (args: string[], input?: string) =>
  execFileSync("gpg", ["--batch", "--homedir", gnupg, ...args], {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "ignore"],
  });

function makeKey(uid: string): { publicKey: string; fingerprint: string } {
  gpg(["--passphrase", "", "--quick-gen-key", uid, "ed25519", "sign", "never"]);
  const fpr = /^fpr:+([0-9A-F]{40}):/m.exec(gpg(["--with-colons", "--list-keys", uid]))![1]!;
  return { publicKey: gpg(["--armor", "--export", fpr]), fingerprint: fpr };
}

beforeAll(async () => {
  if (!GPG) return;
  gnupg = await mkdtemp(path.join(tmpdir(), "polvo-gpg-"));
  key = makeKey("Polvo Test Release <release@example.invalid>");
  otherKey = makeKey("Someone Else <else@example.invalid>");
}, 60_000);
afterAll(async () => {
  if (!gnupg) return;
  try {
    execFileSync("gpgconf", ["--homedir", gnupg, "--kill", "gpg-agent"], { stdio: "ignore" });
  } catch {
    // No agent was started.
  }
  await rm(gnupg, { recursive: true, force: true });
});

/** Publishes a Claude release on the fake server, its manifest signed by `signer`. */
async function publishClaude(
  v: string,
  o: {
    signer?: string;
    body?: Buffer;
    checksum?: string;
    manifestVersion?: string;
    platform?: string;
    size?: number;
  } = {},
) {
  const body = o.body ?? script(`${v} (Claude Code)`);
  const manifest = JSON.stringify({
    version: o.manifestVersion ?? v,
    platforms: {
      [o.platform ?? `linux-${arch}`]: {
        binary: "claude",
        checksum: o.checksum ?? sha(body),
        size: o.size ?? body.length,
      },
    },
  });
  const dir = await mkdtemp(path.join(tmpdir(), "polvo-manifest-"));
  await writeFile(path.join(dir, "m.json"), manifest);
  gpg([
    "--local-user",
    o.signer ?? key.fingerprint,
    "--detach-sign",
    "-o",
    path.join(dir, "m.sig"),
    path.join(dir, "m.json"),
  ]);
  files.set(`/claude/${v}/manifest.json`, Buffer.from(manifest));
  files.set(`/claude/${v}/manifest.json.sig`, await readFile(path.join(dir, "m.sig")));
  files.set(`/claude/${v}/linux-${arch}/claude`, body);
  await rm(dir, { recursive: true, force: true });
}

const claude = (v: string): HarnessRecipe =>
  claudeRecipe({ version: v, ...key }, { base: `${base}/claude` });

let root = "";
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "polvo-harness-"));
  files.clear();
  hits.clear();
  holdPath = null;
  redirects.clear();
  chunked.clear();
  return () => rm(root, { recursive: true, force: true });
});

const installerFor = (
  recipes: HarnessRecipe[],
  over: { managed?: boolean; retainMs?: number } = {},
) =>
  createHarnessInstaller({
    root,
    managed: over.managed ?? true,
    recipes,
    log: createMemoryLogger(),
    arch,
    scheme: "http:",
    stallMs: 5_000,
    retainMs: over.retainMs ?? 0,
  });

async function installed(i: ReturnType<typeof installerFor>, id: string) {
  await i.install(id);
  await i.settled(id);
  return (await i.status(id))!;
}

const leftovers = async (id: string) =>
  (await readdir(path.join(root, id))).filter((e) => e.startsWith("."));

describe.skipIf(!GPG)("harness installer: Claude Code (signed manifest)", () => {
  it("installs the pinned version, checked, readable and runnable by all, writable by no one else", async () => {
    await publishClaude("2.1.322");
    const i = installerFor([claude("2.1.322")]);
    const s = await installed(i, "claude");
    expect(s).toMatchObject({
      managed: true,
      pinned: "2.1.322",
      installed: "2.1.322",
      state: "idle",
      error: null,
    });
    expect(await readlink(path.join(root, "claude", "current"))).toBe("2.1.322");
    expect(s.bin).toBe(path.join(root, "claude", "current", "claude"));
    expect(execFileSync(s.bin, ["--version"], { encoding: "utf8" }).trim()).toBe(
      "2.1.322 (Claude Code)",
    );
    expect((await stat(path.join(root, "claude"))).mode & 0o777).toBe(0o755);
    expect((await stat(path.join(root, "claude", "2.1.322"))).mode & 0o777).toBe(0o755);
    expect((await stat(path.join(root, "claude", "2.1.322", "claude"))).mode & 0o777).toBe(0o755);
    expect(await leftovers("claude")).toEqual([]);
  });

  it("does nothing when the pinned version is already current", async () => {
    await publishClaude("2.1.322");
    const i = installerFor([claude("2.1.322")]);
    await installed(i, "claude");
    hits.clear();
    expect((await installed(i, "claude")).installed).toBe("2.1.322");
    expect(hits.size).toBe(0);
  });

  it("two clicks at once make one download; the second gets the running install", async () => {
    await publishClaude("2.1.322");
    holdPath = `/claude/2.1.322/linux-${arch}/claude`;
    const i = installerFor([claude("2.1.322")]);
    const first = await i.install("claude");
    await expect.poll(() => hits.get(holdPath!) ?? 0).toBe(1);
    const second = await i.install("claude");
    expect(first?.state).toBe("installing");
    expect(second?.state).toBe("installing");
    expect((await i.status("claude"))?.phase).toBe("download");
    release();
    await i.settled("claude");
    expect(hits.get(holdPath)).toBe(1);
    expect((await i.status("claude"))?.installed).toBe("2.1.322");
  });

  it("refuses a manifest signed by another key, and installs nothing", async () => {
    await publishClaude("2.1.322", { signer: otherKey.fingerprint });
    const i = installerFor([claude("2.1.322")]);
    const s = await installed(i, "claude");
    expect(s.state).toBe("failed");
    expect(s.error).toMatch(/not signed by Anthropic's release key/);
    expect(s.installed).toBeNull();
    expect(hits.get(`/claude/2.1.322/linux-${arch}/claude`)).toBeUndefined();
    expect(await leftovers("claude")).toEqual([]);
  });

  it("a binary that does not match the signed checksum leaves the previous version current", async () => {
    await publishClaude("2.1.300");
    const i1 = installerFor([claude("2.1.300")]);
    await installed(i1, "claude");
    await publishClaude("2.1.322", { checksum: sha("something else") });
    const i2 = installerFor([claude("2.1.322")]);
    const s = await installed(i2, "claude");
    expect(s).toMatchObject({ state: "failed", installed: "2.1.300" });
    expect(s.error).toMatch(/does not match its signed checksum/);
    expect(await readdir(path.join(root, "claude"))).toEqual(
      expect.not.arrayContaining(["2.1.322"]),
    );
    expect(await leftovers("claude")).toEqual([]);
  });

  it("a CLI that does not print the pinned version is not switched to", async () => {
    await publishClaude("2.1.322", { body: script("9.9.9 (Claude Code)") });
    const s = await installed(installerFor([claude("2.1.322")]), "claude");
    expect(s.state).toBe("failed");
    expect(s.error).toMatch(/did not start on this server/);
    expect(s.installed).toBeNull();
  });

  it("an upgrade switches current and keeps only the new and the previous version", async () => {
    for (const v of ["2.1.300", "2.1.310", "2.1.322"]) {
      await publishClaude(v);
      expect((await installed(installerFor([claude(v)]), "claude")).installed).toBe(v);
    }
    expect((await readdir(path.join(root, "claude"))).sort()).toEqual([
      "2.1.310",
      "2.1.322",
      "current",
    ]);
    expect((await lstat(path.join(root, "claude", "current"))).isSymbolicLink()).toBe(true);
  });

  it("an older version is kept while a run may still use it, then removed (review m3)", async () => {
    const day = 24 * 3_600_000;
    for (const v of ["2.1.300", "2.1.310", "2.1.322"]) {
      await publishClaude(v);
      await installed(installerFor([claude(v)], { retainMs: day }), "claude");
    }
    // 2.1.300 is neither current nor previous: retired, not removed.
    expect((await readdir(path.join(root, "claude"))).sort()).toEqual([
      ".retired-2.1.300",
      "2.1.300",
      "2.1.310",
      "2.1.322",
      "current",
    ]);
    // A later upgrade, once the retention has passed, removes it and its mark.
    await publishClaude("2.1.330");
    await installed(installerFor([claude("2.1.330")], { retainMs: 0 }), "claude");
    expect((await readdir(path.join(root, "claude"))).sort()).toEqual([
      "2.1.322",
      "2.1.330",
      "current",
    ]);
  });

  it("a failure clears on the next good install", async () => {
    files.set(`/claude/2.1.322/manifest.json`, 503);
    const i = installerFor([claude("2.1.322")]);
    expect((await installed(i, "claude")).error).toMatch(/answered 503/);
    await publishClaude("2.1.322");
    expect(await installed(i, "claude")).toMatchObject({
      state: "idle",
      error: null,
      installed: "2.1.322",
    });
  });
});

describe.skipIf(!GPG)("harness installer: Claude Code manifest checks (review m5)", () => {
  it("refuses a signed manifest for another version", async () => {
    await publishClaude("2.1.322", { manifestVersion: "2.1.400" });
    const s = await installed(installerFor([claude("2.1.322")]), "claude");
    expect(s.error).toMatch(/release list is not for version 2\.1\.322/);
    expect(s.installed).toBeNull();
  });

  it("refuses a signed manifest with no build for this platform", async () => {
    await publishClaude("2.1.322", { platform: "linux-riscv64" });
    const s = await installed(installerFor([claude("2.1.322")]), "claude");
    expect(s.error).toMatch(new RegExp(`has no build for linux-${arch}`));
    expect(s.installed).toBeNull();
  });

  it("refuses a binary with the signed hash but not the signed size", async () => {
    // Bigger than the body: the download ends short of the signed size.
    await publishClaude("2.1.322", { size: 100_000 });
    const s = await installed(installerFor([claude("2.1.322")]), "claude");
    expect(s.error).toMatch(/does not match its signed checksum/);
    expect(s.installed).toBeNull();
  });
});

describe("harness installer: Cursor CLI (pinned hash)", () => {
  async function publishCursor(build: string, out = build): Promise<string> {
    const src = await mkdtemp(path.join(tmpdir(), "polvo-cursor-src-"));
    await mkdir(path.join(src, "dist-package", "lib"), { recursive: true });
    await writeFile(path.join(src, "dist-package", "cursor-agent"), script(out), { mode: 0o700 });
    await writeFile(path.join(src, "dist-package", "lib", "index.js"), "// bundled\n", {
      mode: 0o600,
    });
    const tgz = path.join(src, "pkg.tar.gz");
    execFileSync("tar", ["-czf", tgz, "-C", src, "dist-package"]);
    const body = await readFile(tgz);
    files.set(`/cursor/${build}/linux/${arch}/agent-cli-package.tar.gz`, body);
    await rm(src, { recursive: true, force: true });
    return sha(body);
  }
  const cursor = (build: string, hash: string) =>
    cursorRecipe({ build, sha256: { arm64: hash, x64: hash } }, { base: `${base}/cursor` });

  it("installs and unpacks the pinned build with modes pool users can read and run", async () => {
    const hash = await publishCursor("2026.11.17-f532c45");
    const s = await installed(installerFor([cursor("2026.11.17-f532c45", hash)]), "cursor");
    expect(s).toMatchObject({ installed: "2026.11.17-f532c45", state: "idle" });
    const v = path.join(root, "cursor", "2026.11.17-f532c45");
    expect((await stat(path.join(v, "cursor-agent"))).mode & 0o777).toBe(0o755);
    expect((await stat(path.join(v, "lib"))).mode & 0o777).toBe(0o755);
    expect((await stat(path.join(v, "lib", "index.js"))).mode & 0o777).toBe(0o644);
    expect(execFileSync(s.bin, [], { encoding: "utf8" }).trim()).toBe("2026.11.17-f532c45");
  });

  /** A tar archive (ustar) of `members`, gzipped: members a normal `tar -c` would not write. */
  function tarball(
    members: {
      name: string;
      type?: "file" | "symlink";
      mode?: number;
      body?: string;
      link?: string;
    }[],
  ): Buffer {
    const blocks: Buffer[] = [];
    for (const m of members) {
      const body = Buffer.from(m.body ?? "");
      const h = Buffer.alloc(512);
      const put = (s: string, at: number, len: number) => h.write(s, at, len, "latin1");
      const field = (n: number, at: number, len: number) =>
        put(`${n.toString(8).padStart(len - 1, "0")}\0`, at, len);
      put(m.name, 0, 100);
      field(m.mode ?? 0o644, 100, 8);
      field(0, 108, 8);
      field(0, 116, 8);
      field(m.type === "symlink" ? 0 : body.length, 124, 12);
      field(0, 136, 12);
      put("        ", 148, 8);
      put(m.type === "symlink" ? "2" : "0", 156, 1);
      if (m.link) put(m.link, 157, 100);
      put("ustar\0", 257, 6);
      put("00", 263, 2);
      let sum = 0;
      for (const b of h) sum += b;
      put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
      blocks.push(h);
      if (m.type !== "symlink" && body.length) {
        blocks.push(body, Buffer.alloc((512 - (body.length % 512)) % 512));
      }
    }
    blocks.push(Buffer.alloc(1024));
    return gzipSync(Buffer.concat(blocks));
  }
  const publishTar = (build: string, body: Buffer) => {
    files.set(`/cursor/${build}/linux/${arch}/agent-cli-package.tar.gz`, body);
    return sha(body);
  };

  it("hostile tar members (.., an absolute path, a write through a symlink) land nowhere outside (review m5)", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "polvo-tar-target-"));
    const abs = path.join(outside, "abs-escape");
    try {
      const build = "2026.11.17-hostile";
      const hash = publishTar(
        build,
        tarball([
          { name: "dist-package/cursor-agent", mode: 0o755, body: `#!/bin/sh\necho ${build}\n` },
          { name: "dist-package/../../escape-dotdot", body: "x" },
          { name: abs, body: "x" },
          { name: "dist-package/link", type: "symlink", link: outside },
          { name: "dist-package/link/pwned", body: "x" },
        ]),
      );
      await installed(installerFor([cursor(build, hash)]), "cursor");
      for (const p of [
        path.join(root, "escape-dotdot"),
        path.join(root, "cursor", "escape-dotdot"),
        path.join(path.dirname(root), "escape-dotdot"),
        abs,
        path.join(outside, "pwned"),
      ])
        expect(
          await lstat(p).then(
            () => true,
            () => false,
          ),
          p,
        ).toBe(false);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("setuid and setgid bits in the archive never reach the installed files (review m5)", async () => {
    const build = "2026.11.17-setuid";
    const hash = publishTar(
      build,
      tarball([
        { name: "dist-package/cursor-agent", mode: 0o4755, body: `#!/bin/sh\necho ${build}\n` },
        { name: "dist-package/lib/index.js", mode: 0o6644, body: "// x\n" },
      ]),
    );
    const s = await installed(installerFor([cursor(build, hash)]), "cursor");
    expect(s.installed).toBe(build);
    const v = path.join(root, "cursor", build);
    expect((await stat(path.join(v, "cursor-agent"))).mode & 0o7777).toBe(0o755);
    expect((await stat(path.join(v, "lib", "index.js"))).mode & 0o7777).toBe(0o644);
  });

  it("follows a redirect to another host: the pinned hash decides, not the host (review m5)", async () => {
    const build = "2026.11.17-f532c45";
    const hash = await publishCursor(build);
    const real = `/cursor/${build}/linux/${arch}/agent-cli-package.tar.gz`;
    files.set(`/mirror${real}`, files.get(real)!);
    files.delete(real);
    // 127.0.0.1 -> localhost: another host name, same scheme.
    redirects.set(real, `${base.replace("127.0.0.1", "localhost")}/mirror${real}`);
    const s = await installed(installerFor([cursor(build, hash)]), "cursor");
    expect(s.installed).toBe(build);
    expect(hits.get(`/mirror${real}`)).toBe(1);

    // The same redirect to other bytes is refused by the hash.
    files.set(`/mirror${real}`, Buffer.from("something else"));
    const other = "2026.11.18-other";
    redirects.set(
      `/cursor/${other}/linux/${arch}/agent-cli-package.tar.gz`,
      `${base}/mirror${real}`,
    );
    const t = await installed(installerFor([cursor(other, hash)]), "cursor");
    expect(t.error).toMatch(/does not match the checksum pinned/);
  });

  it("refuses a body larger than the limit when no content-length announces it (review m5)", async () => {
    const big = Buffer.alloc(4096, 1);
    files.set("/big", big);
    chunked.add("/big");
    const dir = await mkdtemp(path.join(tmpdir(), "polvo-big-"));
    try {
      await expect(
        fetchToFile(
          `${base}/big`,
          path.join(dir, "f"),
          1000,
          { stallMs: 5_000, scheme: "http:" },
          () => undefined,
        ),
      ).rejects.toThrow(/larger than expected/);
      await expect(
        fetchBytes(`${base}/big`, 1000, { stallMs: 5_000, scheme: "http:" }),
      ).rejects.toThrow(/larger than expected/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses a tarball whose hash is not the pinned one", async () => {
    await publishCursor("2026.11.17-f532c45");
    const s = await installed(
      installerFor([cursor("2026.11.17-f532c45", sha("not it"))]),
      "cursor",
    );
    expect(s.state).toBe("failed");
    expect(s.error).toMatch(/does not match the checksum pinned/);
    expect(s.installed).toBeNull();
    expect(await leftovers("cursor")).toEqual([]);
  });
});

describe("harness installer: failures and refusals", () => {
  const fake = (over: Partial<HarnessRecipe>): HarnessRecipe => ({
    id: "fake",
    name: "Fake CLI",
    version: "1.0.0",
    bin: "fake",
    sizeMb: 10,
    versionMatches: (out) => out.trim() === "1.0.0",
    fetch: async (dir) => writeFile(path.join(dir, "fake"), script("1.0.0"), { mode: 0o700 }),
    ...over,
  });

  it("no network: says it could not reach the host", async () => {
    const recipe = claudeRecipe(
      { version: "2.1.322", ...key },
      { base: "http://127.0.0.1:9/claude" },
    );
    const s = await installed(installerFor([recipe]), "claude");
    expect(s.error).toMatch(
      /^Could not reach 127\.0\.0\.1:9\. Check that this server can reach the internet/,
    );
  });

  it("a full disk: says so, with the size it needs", async () => {
    const s = await installed(
      installerFor([
        fake({
          fetch: () => Promise.reject(Object.assign(new Error("write"), { code: "ENOSPC" })),
        }),
      ]),
      "fake",
    );
    expect(s.error).toMatch(/^The disk is full\. Fake CLI needs about 10 MB free/);
    expect(await leftovers("fake")).toEqual([]);
  });

  it("refuses a download that redirects or is not over the expected scheme", async () => {
    const i = createHarnessInstaller({
      root,
      managed: true,
      recipes: [claudeRecipe({ version: "2.1.322", ...key }, { base: `${base}/claude` })],
      log: createMemoryLogger(),
      arch,
    });
    const s = await installed(i, "claude");
    expect(s.error).toMatch(/not https:/);
    expect(hits.size).toBe(0);
  });

  it("outside the container: nothing installs, status says the owner manages it", async () => {
    const i = installerFor([fake({})], { managed: false });
    await expect(i.install("fake")).rejects.toThrow(/you install Fake CLI yourself/);
    expect(await i.status("fake")).toMatchObject({
      managed: false,
      installed: null,
      state: "idle",
    });
    expect(await i.status("nope")).toBeNull();
    expect(await i.install("nope")).toBeNull();
  });

  it("removes a stage a crash left behind", async () => {
    await mkdir(path.join(root, "fake", ".stage-1.0.0-old"), { recursive: true });
    expect((await installed(installerFor([fake({})]), "fake")).installed).toBe("1.0.0");
    expect(await leftovers("fake")).toEqual([]);
  });
});

describe("harness installer: the --version check as the reserved check uid (review M3)", () => {
  const CHECK = { uid: 60998, gid: 60998 };
  // The CLI writes a tree into its HOME on its first start, as the real ones do.
  const writer: HarnessRecipe = {
    id: "fake",
    name: "Fake CLI",
    version: "1.0.0",
    bin: "fake",
    sizeMb: 1,
    versionMatches: (out) => out.trim() === "1.0.0",
    fetch: async (dir) =>
      writeFile(
        path.join(dir, "fake"),
        '#!/bin/sh\nmkdir -p "$HOME/.cfg/deep" && echo x >"$HOME/.cfg/deep/f"\necho 1.0.0\n',
        { mode: 0o700 },
      ),
  };

  /** An installer whose "as the check uid" commands run as this process, recording each call. */
  function checked(o: { emptyHome: boolean; stopOk?: boolean }) {
    const calls: string[] = [];
    const log = createMemoryLogger();
    const i = createHarnessInstaller({
      root,
      managed: true,
      recipes: [writer],
      log,
      arch,
      versionAs: CHECK,
      stopUid: (uid) => {
        calls.push(`stop ${uid}`);
        return Promise.resolve(o.stopOk ?? true);
      },
      ops: {
        chown: (p, uid) => Promise.resolve(void calls.push(`chown ${path.basename(p)} ${uid}`)),
        exec: (bin, args, opts) => {
          calls.push(`exec ${path.basename(bin)} ${args[0]} as ${opts.runAs?.uid ?? "self"}`);
          // The check uid's own cleanup: done for real, or not at all (a uid that cannot empty it).
          if (bin === "/usr/bin/find" && !o.emptyHome)
            return Promise.resolve({ ok: true, code: 0, stdout: "", stderr: "", error: null });
          const { runAs: _ignored, ...rest } = opts;
          return execCapture(bin, args, rest);
        },
      },
    });
    return { i, calls, log };
  }

  it("makes the HOME in its own 0711 folder, gives only that to the uid, kills before and after, empties as the uid", async () => {
    const { i, calls } = checked({ emptyHome: true });
    expect((await installed(i, "fake")).installed).toBe("1.0.0");
    const home = /^chown (home-\S+) 60998$/.exec(calls.find((c) => c.startsWith("chown"))!)![1];
    expect(calls).toEqual([
      "stop 60998",
      `chown ${home} 60998`,
      "exec fake --version as 60998",
      "stop 60998",
      "exec find " + path.join(root, ".check", home!) + " as 60998",
    ]);
    const parent = await stat(path.join(root, ".check"));
    expect(parent.mode & 0o777).toBe(0o711);
    expect(await readdir(path.join(root, ".check"))).toEqual([]);
  });

  it("never deletes the uid's tree itself: a HOME the uid did not empty is left, and logged", async () => {
    const { i, log } = checked({ emptyHome: false });
    expect((await installed(i, "fake")).installed).toBe("1.0.0");
    const left = await readdir(path.join(root, ".check"));
    expect(left).toHaveLength(1);
    expect(await readFile(path.join(root, ".check", left[0]!, ".cfg/deep/f"), "utf8")).toBe("x\n");
    expect(JSON.stringify(log.entries)).toMatch(/a harness check HOME was left/);
  });

  it("a check uid that still runs a process after the kill fails the install, nothing changed", async () => {
    const { i } = checked({ emptyHome: true, stopOk: false });
    const s = await installed(i, "fake");
    expect(s.installed).toBeNull();
    expect(s.error).toMatch(/check user still runs a process/);
  });
});

describe("dearmor", () => {
  it("decodes the armoured body and drops headers and the checksum line", () => {
    const body = Buffer.from("hello, packets");
    const armored = `-----BEGIN PGP PUBLIC KEY BLOCK-----\nComment: x\n\n${body.toString("base64")}\n=abcd\n-----END PGP PUBLIC KEY BLOCK-----\n`;
    expect(dearmor(armored).equals(body)).toBe(true);
  });
});
