// Plain http remotes: refused everywhere, except a loopback literal under an explicit dev/test base
// (a fake GitHub), never in production. No network: every refusal happens before git runs.
import { mkdirSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  classifyRemoteUrl,
  createWorkspaces,
  isLoopbackHttpUrl,
  loopbackGitBaseFromEnv,
} from "../src/index.js";
import { withRemoteEnv } from "../src/remote.js";
import { makeFixture } from "./helpers.js";

const BASE = "http://127.0.0.1:5480/git";
const TOKEN = { kind: "token", username: "x-access-token", token: "tok-1" } as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("classifyRemoteUrl and http", () => {
  test("loopback http is refused without the option", () => {
    for (const u of ["http://127.0.0.1:5480/git/a/b.git", "http://localhost/x", "http://[::1]:1/x"])
      expect(() => classifyRemoteUrl(u, { allowLocal: false })).toThrow(/unsupported remote URL/);
    expect(() =>
      classifyRemoteUrl("http://127.0.0.1/x", { allowLocal: true, allowLoopbackHttp: false }),
    ).toThrow();
  });

  test("loopback literals are accepted with the option", () => {
    for (const u of [
      "http://127.0.0.1:5480/git/a/b.git",
      "http://127.0.0.1/a.git",
      "http://localhost:8080/a.git",
      "http://LOCALHOST/a.git",
      "http://[::1]:5480/a.git",
    ])
      expect(classifyRemoteUrl(u, { allowLocal: false, allowLoopbackHttp: true })).toBe("http");
  });

  test("a non-loopback http host is refused even with the option", () => {
    for (const u of [
      "http://github.com/a/b.git",
      "http://10.0.0.1/a.git",
      "http://192.168.1.2/a.git",
      "http://0.0.0.0/a.git",
      "http://127.1/a.git",
      "http://0x7f000001/a.git",
      "http://127.0.0.2/a.git",
      "http://127.0.0.1.evil.com/a.git",
      "http://localhost.evil.com/a.git",
      "http://[::ffff:127.0.0.1]/a.git",
    ])
      expect(() => classifyRemoteUrl(u, { allowLocal: false, allowLoopbackHttp: true })).toThrow();
  });

  test("credentials in an http URL are still refused", () => {
    for (const u of [
      "http://u:p@127.0.0.1/a.git",
      "http://tok@127.0.0.1/a.git",
      "http://u:p@localhost:1/a.git",
    ])
      expect(() => classifyRemoteUrl(u, { allowLocal: false, allowLoopbackHttp: true })).toThrow(
        /credentials/,
      );
    expect(isLoopbackHttpUrl("http://u:p@127.0.0.1/a.git")).toBe(false);
  });

  test("the option changes nothing for https, ssh and local paths", () => {
    const o = { allowLocal: false, allowLoopbackHttp: true };
    expect(classifyRemoteUrl("https://github.com/a/b.git", o)).toBe("https");
    expect(classifyRemoteUrl("git@github.com:a/b.git", o)).toBe("ssh");
    for (const u of ["https://u:p@h/x", "/srv/x.git", "file:///x", "ext::sh -c id", "-uexploit"])
      expect(() => classifyRemoteUrl(u, o)).toThrow();
  });
});

describe("withRemoteEnv and http", () => {
  test("http joins the protocols for that call only, with the token askpass", async () => {
    await withRemoteEnv(
      `${BASE}/a/b.git`,
      TOKEN,
      { allowLocal: false, allowLoopbackHttp: true },
      (env, protocols) => {
        expect(protocols).toEqual(["http"]);
        expect(env.GIT_ASKPASS).toBeTruthy();
        expect(env.POLVO_GIT_TOKEN).toBe("tok-1");
        return Promise.resolve();
      },
    );
    await withRemoteEnv(
      "https://github.com/a/b.git",
      TOKEN,
      { allowLocal: false, allowLoopbackHttp: true },
      (_env, protocols) => {
        expect(protocols).toEqual(["https"]);
        return Promise.resolve();
      },
    );
  });

  test("without the option a loopback http remote never reaches git", async () => {
    const fn = vi.fn(() => Promise.resolve());
    await expect(
      withRemoteEnv(`${BASE}/a/b.git`, TOKEN, { allowLocal: false }, fn),
    ).rejects.toMatchObject({ code: "config" });
    await expect(
      withRemoteEnv(`${BASE}/a/b.git`, undefined, { allowLocal: false }, fn),
    ).rejects.toMatchObject({ code: "config" });
    expect(fn).not.toHaveBeenCalled();
  });

  test("an ssh key is still refused over http", async () => {
    await expect(
      withRemoteEnv(
        `${BASE}/a/b.git`,
        { kind: "ssh_key", privateKey: "K", knownHosts: "h ssh-ed25519 AAAA" },
        { allowLocal: false, allowLoopbackHttp: true },
        () => Promise.resolve(),
      ),
    ).rejects.toMatchObject({ code: "config" });
  });
});

describe("loopbackGitBaseFromEnv (the API composition's gate)", () => {
  test("only a loopback http POLVO_GITHUB_GIT_BASE outside production", () => {
    expect(loopbackGitBaseFromEnv({})).toBeNull();
    expect(loopbackGitBaseFromEnv({ POLVO_GITHUB_GIT_BASE: `${BASE}/` })).toBe(BASE);
    expect(
      loopbackGitBaseFromEnv({ POLVO_GITHUB_GIT_BASE: BASE, NODE_ENV: "development" }),
    ).toBe(BASE);
    expect(
      loopbackGitBaseFromEnv({ POLVO_GITHUB_GIT_BASE: BASE, NODE_ENV: "production" }),
    ).toBeNull();
    for (const b of [
      "https://github.com",
      "http://github.com",
      "http://10.0.0.1:5480/git",
      "http://u:p@127.0.0.1/git",
      "https://127.0.0.1:5480/git",
    ])
      expect(loopbackGitBaseFromEnv({ POLVO_GITHUB_GIT_BASE: b })).toBeNull();
  });
});

describe("createWorkspaces and allowLoopbackHttp", () => {
  const mirror = (ws: ReturnType<typeof createWorkspaces>, data: string, url: string) => {
    const mirrorPath = path.join(data, "repos", "s", `m${Math.random().toString(36).slice(2)}.git`);
    mkdirSync(path.dirname(mirrorPath), { recursive: true });
    return ws.createMirror({ source: { kind: "clone", url }, mirrorPath, gid: null });
  };

  test("refuses http outside the base, and everywhere without the option", async () => {
    const f = makeFixture({ ws: { allowLocalRemotes: false, allowLoopbackHttp: { base: BASE } } });
    const plain = createWorkspaces({ dataDir: f.data });
    try {
      for (const url of [
        "http://127.0.0.1:5481/git/a/b.git", // another port
        "http://127.0.0.1:5480/other/a/b.git", // outside the base path
        "http://127.0.0.1:5480/gitx/a/b.git", // a prefix, not a path segment
        "http://github.com/a/b.git",
      ])
        await expect(mirror(f.ws, f.data, url)).rejects.toMatchObject({ code: "config" });
      await expect(mirror(plain, f.data, `${BASE}/a/b.git`)).rejects.toMatchObject({
        code: "config",
      });
      await expect(
        f.ws.remoteHead({
          mirrorPath: path.join(f.data, "nope.git"),
          remoteUrl: "http://127.0.0.1:9/x.git",
          branch: "main",
        }),
      ).rejects.toMatchObject({ code: "config" });
    } finally {
      f.cleanup();
    }
  });

  test("a non-loopback base is a configuration error", () => {
    expect(() => createWorkspaces({ allowLoopbackHttp: { base: "http://10.0.0.1/git" } })).toThrow(
      /loopback/,
    );
    expect(() => createWorkspaces({ allowLoopbackHttp: { base: "https://github.com" } })).toThrow(
      /loopback/,
    );
  });

  test("production ignores the option: http stays refused", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const f = makeFixture({ ws: { allowLocalRemotes: false, allowLoopbackHttp: { base: BASE } } });
    try {
      await expect(mirror(f.ws, f.data, `${BASE}/a/b.git`)).rejects.toMatchObject({
        code: "config",
      });
    } finally {
      f.cleanup();
    }
  });
});
