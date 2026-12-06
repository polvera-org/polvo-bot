// The plugin as the kernel hosts it: which sign-in a run gets, from what the host passes.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";

import { DEFAULT_RUN_LIMITS, type SecretValue } from "@polvo/kernel";
import {
  collectRun,
  createTestHost,
  FAKE_CLI_PATH,
  removeRunDirs,
  tempRunRequest,
} from "@polvo/kernel/testing";

import { readableSkillsDirOf } from "../src/args.js";
import { fixedAuth, OAUTH_BETA } from "../src/auth.js";
import { API_KEY_NOT_SUBSCRIPTION, createClaudeHarness } from "../src/harness.js";
import { createClaudePlugin } from "../src/plugin.js";
import { sandboxCacheEnv, sandboxCacheRoot } from "../src/settings.js";
import { FIXTURES } from "./support.js";

async function prepared(o: {
  env?: Record<string, string>;
  secrets?: Record<string, string>;
  config?: Record<string, unknown>;
  req?: Parameters<typeof tempRunRequest>[0];
}) {
  const host = await createTestHost({
    plugins: [createClaudePlugin()],
    env: o.env ?? {},
    secrets: { claude: o.secrets ?? {} },
    config: { claude: { binaryPath: FAKE_CLI_PATH, ...o.config } },
  });
  const harness = host.registry.harness("claude")!;
  const req = tempRunRequest(o.req);
  const p = await harness.prepare(req);
  const at = p.argv.indexOf("--settings");
  const settings = JSON.parse(readFileSync(p.argv[at + 1]!, "utf8")) as {
    autoMemoryEnabled?: boolean;
    permissions?: { disableBypassPermissionsMode?: string };
    sandbox?: {
      enabled: boolean;
      failIfUnavailable: boolean;
      allowUnsandboxedCommands: boolean;
      filesystem: Record<string, string[]>;
      network: { allowedDomains: string[] };
    };
  };
  await p.cleanup();
  removeRunDirs(req);
  await host.dispose();
  return { p, req, settings };
}

const TOKEN = "sk-ant-oat01-from-settings";

/** A run started through the plugin's harness, with the fake CLI echoing what it was given. */
async function echoRun(o: {
  env?: Record<string, string>;
  secrets?: Record<string, SecretValue | string>;
  req?: Parameters<typeof tempRunRequest>[0];
}) {
  const host = await createTestHost({
    plugins: [createClaudePlugin()],
    env: o.env ?? {},
    secrets: { claude: o.secrets ?? {} },
    config: { claude: { binaryPath: FAKE_CLI_PATH } },
  });
  const req = tempRunRequest(o.req);
  const dir = mkdtempSync(join(tmpdir(), "polvo-claude-echo-"));
  const file = join(dir, "echo.json");
  req.env.FAKE_CLI_SCENARIO = "echo";
  req.env.FAKE_CLI_ECHO_FILE = file;
  try {
    const { events } = await collectRun(await host.registry.harness("claude")!.start(req));
    const echo = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as { argv: string[]; env: Record<string, string> })
      : null;
    if (!echo) throw new Error(`the run did not start: ${JSON.stringify(events)}`);
    return { echo, req, events };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    removeRunDirs(req);
    await host.dispose();
  }
}

const flag = (argv: string[], f: string) => argv[argv.indexOf(f) + 1];
const withMcp: Parameters<typeof tempRunRequest>[0] = {
  mcp: { name: "polvo", url: "http://127.0.0.1:9/mcp", token: "t", tools: [] },
};

describe("claude plugin", () => {
  it("development (POLVO_ISOLATION=none): the user's own login, nothing else of the host", async () => {
    const { p, req } = await prepared({
      env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev", SECRET_OF_HOST: "x" },
    });
    expect(p.env.HOME).toBe("/Users/dev");
    expect(p.env.USER).toBe("dev");
    expect(p.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(Object.keys(p.env).sort()).toEqual(
      [
        ...new Set([
          ...Object.keys(req.env),
          "HOME",
          "USER",
          "LOGNAME",
          "MCP_TOOL_TIMEOUT",
          "CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT",
          "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
          "DISABLE_AUTOUPDATER",
          "DISABLE_UPDATES",
          "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
          "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
          "BASH_DEFAULT_TIMEOUT_MS",
          ...Object.keys(sandboxCacheEnv(req)),
        ]),
      ].sort(),
    );
  });

  it("development: shell commands sandboxed, HOME unreadable but the checkout and build tools", async () => {
    const { p, req, settings } = await prepared({
      env: {
        POLVO_ISOLATION: "none",
        HOME: "/Users/dev",
        USER: "dev",
        POLVO_BUILD_PATH: "/Users/dev/.nvm/versions/node/v22/bin:/opt/pnpm:/usr/bin:/opt/pnpm",
      },
      req: { network: true },
    });
    expect(settings.autoMemoryEnabled).toBe(false);
    expect(settings.permissions?.disableBypassPermissionsMode).toBe("disable");
    const sb = settings.sandbox!;
    expect(sb).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
    });
    expect(sb.filesystem.denyRead).toEqual(["/Users/dev", req.runDir]);
    expect(sb.filesystem.allowRead).toEqual(
      expect.arrayContaining([
        req.workdir,
        "/Users/dev/.nvm/versions/node/v22",
        "/opt/pnpm",
        "/usr",
      ]),
    );
    expect(sb.filesystem.allowWrite).toContain(req.workdir);
    expect(sb.filesystem.allowWrite).not.toContain("/Users/dev");
    expect(sb.filesystem.denyWrite).toContain(req.runDir);
    expect(sb.network.allowedDomains).toContain("registry.npmjs.org");
    // build tools first on PATH, once each, then the run's own PATH
    const path = p.env.PATH!.split(":");
    expect(path.slice(0, 3)).toEqual([
      "/Users/dev/.nvm/versions/node/v22/bin",
      "/opt/pnpm",
      "/usr/bin",
    ]);
    expect(new Set(path).size).toBe(path.length);
    expect(path).toEqual(expect.arrayContaining(req.env.PATH!.split(":")));
  });

  it("development: nothing under HOME is writable but the checkout and the space's own caches", async () => {
    // The data directory lives in HOME, as `~/.polvo-dev` does on the owner's Mac.
    const home = mkdtempSync(join(tmpdir(), "polvo-fake-home-"));
    const data = join(home, ".polvo-dev");
    const dirs = {
      workdir: join(data, "scratch", "abcd", "s1"),
      home: join(data, "agent-home", "abcd"),
      runDir: join(data, "runs", "r1"),
    };
    for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
    try {
      const { p, settings } = await prepared({
        env: {
          POLVO_ISOLATION: "none",
          HOME: home,
          USER: "dev",
          POLVO_BUILD_PATH: [join(home, "Library", "pnpm"), "/usr/bin"].join(":"),
        },
        req: { ...dirs, network: true },
      });
      const fs = settings.sandbox!.filesystem;
      const caches = sandboxCacheRoot(dirs);
      expect(caches.startsWith(dirs.home + sep)).toBe(true);
      expect(fs.allowWrite).toEqual([dirs.workdir, caches]);
      const inside = (p: string, root: string) => p === root || p.startsWith(root + sep);
      for (const w of fs.allowWrite!.filter((w) => inside(w, home)))
        expect(inside(w, dirs.workdir) || inside(w, caches), w).toBe(true);
      // None of the owner's own caches, readable or writable.
      const touches = (list: string[], owner: string) =>
        list.some((x) => inside(join(home, owner), x) || inside(x, join(home, owner)));
      for (const owner of [".npm", ".cache", "Library/Caches/pnpm"])
        expect(touches(fs.allowWrite!, owner), owner).toBe(false);
      for (const owner of [".npm", "Library/Caches/pnpm"])
        expect(touches(fs.allowRead!, owner), owner).toBe(false);
      // Nothing of ~/.cache (other tools keep tokens there) is readable.
      expect(fs.allowRead!.filter((x) => inside(x, join(home, ".cache")))).toEqual([]);
      // pnpm's own folder (it holds the `pnpm` program) is on the build path: read, never written.
      expect(touches(fs.allowWrite!, "Library/pnpm"), "Library/pnpm").toBe(false);
      expect(fs.allowRead).toContain(join(home, "Library", "pnpm"));
      // Node 26 has no corepack: nothing points a run at one.
      expect(Object.keys(p.env).some((k) => k.startsWith("COREPACK_"))).toBe(false);
      // Every other cache variable points into the space's caches, and the folders exist.
      const env = sandboxCacheEnv(dirs);
      for (const [k, v] of Object.entries(env)) {
        expect(p.env[k], k).toBe(v);
        if (/^(npm_config_cache|npm_config_.*_dir|XDG_)/.test(k)) {
          expect(inside(v, caches), k).toBe(true);
          expect(existsSync(v), k).toBe(true);
        }
      }
      expect(Object.keys(env)).toEqual(
        expect.arrayContaining([
          "npm_config_cache",
          "npm_config_store_dir",
          "npm_config_cache_dir",
          "XDG_CACHE_HOME",
        ]),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("development: the agent's own memory folder, outside the checkout, is readable and writable", async () => {
    // As on the owner's Mac: `.polvo/memory/<agent>` in the checkout links to
    // `~/.polvo-dev/memory/<space>/<agent>`, under the denied HOME. Seatbelt checks the target.
    const home = mkdtempSync(join(tmpdir(), "polvo-fake-home-"));
    const data = join(home, ".polvo-dev");
    const memoryRoot = join(data, "memory", "abcd");
    const dirs = {
      workdir: join(data, "scratch", "abcd", "s1"),
      home: join(data, "agent-home", "abcd"),
      runDir: join(data, "runs", "r1"),
      memoryDir: join(memoryRoot, "scout"),
    };
    for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
    try {
      const { p, settings } = await prepared({
        env: { POLVO_ISOLATION: "none", HOME: home, USER: "dev" },
        req: dirs,
      });
      const fs = settings.sandbox!.filesystem;
      expect(fs.denyRead).toContain(home);
      expect(fs.allowRead).toContain(dirs.memoryDir);
      expect(fs.allowWrite).toEqual([dirs.workdir, dirs.memoryDir, sandboxCacheRoot(dirs)]);
      expect(fs.denyWrite).toContain(join(dirs.memoryDir, ".claude"));
      expect(fs.denyWrite).toContain(join(dirs.memoryDir, ".git"));
      // Never the memory root (its .git) or another agent's folder.
      for (const list of [fs.allowRead!, fs.allowWrite!])
        expect(list.filter((x) => x === memoryRoot || x.startsWith(memoryRoot + sep))).toEqual([
          dirs.memoryDir,
        ]);
      const allow = p.argv.slice(p.argv.indexOf("--allowedTools") + 1);
      expect(allow).toEqual(
        expect.arrayContaining([`Read(/${dirs.memoryDir}/**)`, `Edit(/${dirs.memoryDir}/**)`]),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("development: the run's skills folder is readable by shell commands, never writable", async () => {
    // As on the owner's Mac: the data folder, the state folder with it, in the denied HOME.
    const home = mkdtempSync(join(tmpdir(), "polvo-fake-home-"));
    const data = join(home, ".polvo-dev");
    const dirs = {
      workdir: join(data, "scratch", "abcd", "s1"),
      home: join(data, "agent-home", "abcd"),
      runDir: join(data, "runs", "r1"),
      stateDir: join(data, "harness-state", "abcd"),
    };
    for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
    const env = { POLVO_ISOLATION: "none", HOME: home, USER: "dev" };
    const skills = [
      { name: "Work loop", description: "d", body: "b", files: [{ path: "references/board.md", content: "B" }] },
    ];
    const under = (list: string[], dir: string) => list.filter((x) => x === dir || x.startsWith(dir + sep));
    try {
      const { req, settings } = await prepared({ env, req: { ...dirs, skills } });
      const plugin = readableSkillsDirOf(req)!;
      expect(plugin).toMatch(new RegExp(`^${join(dirs.stateDir, "claude", "skills")}/[0-9a-f]{32}$`));
      const fs = settings.sandbox!.filesystem;
      expect(fs.denyRead).toEqual([home, dirs.runDir]);
      expect(under(fs.allowRead!, dirs.stateDir)).toEqual([plugin]);
      expect(under(fs.allowRead!, dirs.runDir)).toEqual([]);
      expect(under(fs.allowWrite!, dirs.stateDir)).toEqual([]);
      expect(fs.denyWrite).toEqual(expect.arrayContaining([dirs.runDir, plugin]));
      // No skills, no entry.
      const none = await prepared({ env, req: dirs });
      expect(under(none.settings.sandbox!.filesystem.allowRead!, dirs.stateDir)).toEqual([]);
      // An untrusted run is handed no skills at all.
      const untrusted = await prepared({ env, req: { ...dirs, skills, profile: "untrusted" } });
      expect(under(untrusted.settings.sandbox!.filesystem.allowRead!, dirs.stateDir)).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("development: the space's shared folder gets the agent folder's sandbox entries", async () => {
    const home = mkdtempSync(join(tmpdir(), "polvo-fake-home-"));
    const data = join(home, ".polvo-dev");
    const memoryRoot = join(data, "memory", "abcd");
    const dirs = {
      workdir: join(data, "scratch", "abcd", "s1"),
      home: join(data, "agent-home", "abcd"),
      runDir: join(data, "runs", "r1"),
      memoryDir: join(memoryRoot, "scout"),
      knowledgeDir: join(memoryRoot, "_shared"),
    };
    for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
    try {
      const { p, settings } = await prepared({
        env: { POLVO_ISOLATION: "none", HOME: home, USER: "dev" },
        req: dirs,
      });
      const fs = settings.sandbox!.filesystem;
      expect(fs.allowRead).toContain(dirs.knowledgeDir);
      expect(fs.allowWrite).toEqual([
        dirs.workdir,
        dirs.memoryDir,
        dirs.knowledgeDir,
        sandboxCacheRoot(dirs),
      ]);
      expect(fs.denyWrite).toContain(join(dirs.knowledgeDir, ".claude"));
      expect(fs.denyWrite).toContain(join(dirs.knowledgeDir, ".git"));
      for (const list of [fs.allowRead!, fs.allowWrite!])
        expect(list.filter((x) => x === memoryRoot || x.startsWith(memoryRoot + sep))).toEqual([
          dirs.memoryDir,
          dirs.knowledgeDir,
        ]);
      const allow = p.argv.slice(p.argv.indexOf("--allowedTools") + 1);
      expect(allow).toEqual(
        expect.arrayContaining([`Read(/${dirs.knowledgeDir}/**)`, `Edit(/${dirs.knowledgeDir}/**)`]),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("development: an extra folder gets the checkout's sandbox entries", async () => {
    const home = mkdtempSync(join(tmpdir(), "polvo-fake-home-"));
    const data = join(home, ".polvo-dev");
    const dirs = {
      workdir: join(data, "checkouts", "abcd", "s1"),
      home: join(data, "agent-home", "abcd"),
      runDir: join(data, "runs", "r1"),
    };
    const web = join(data, "checkouts", "abcd", "s1--w2");
    for (const d of [...Object.values(dirs), web]) mkdirSync(d, { recursive: true });
    try {
      const { p, settings } = await prepared({
        env: { POLVO_ISOLATION: "none", HOME: home, USER: "dev" },
        req: { ...dirs, extraDirs: [web] },
      });
      const fs = settings.sandbox!.filesystem;
      expect(fs.allowRead).toContain(web);
      expect(fs.allowWrite).toEqual([dirs.workdir, web, sandboxCacheRoot(dirs)]);
      expect(fs.denyWrite).toContain(join(web, ".claude"));
      expect(p.argv).toEqual(expect.arrayContaining(["--add-dir", web]));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("development: /bin on the build path stays /bin, never / (which re-denies all of HOME)", async () => {
    const { settings } = await prepared({
      env: {
        POLVO_ISOLATION: "none",
        HOME: "/Users/dev",
        USER: "dev",
        POLVO_BUILD_PATH: "/bin:/usr/bin",
      },
    });
    const allowRead = settings.sandbox!.filesystem.allowRead!;
    expect(allowRead).toEqual(expect.arrayContaining(["/bin", "/usr"]));
    expect(allowRead).not.toContain("/");
  });

  it("homelab: the run's cache variables are left alone", async () => {
    const { p } = await prepared({ env: { HOME: "/Users/dev" } });
    expect(p.env.npm_config_cache).toBeUndefined();
    expect(p.env.XDG_CACHE_HOME).toBeUndefined();
  });

  it("development: network off gives shell commands no hosts", async () => {
    const { settings } = await prepared({
      env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev" },
      req: { network: false },
    });
    expect(settings.sandbox!.network.allowedDomains).toEqual([]);
  });

  it("development: prompts go to the permission tool unless the host says it is unavailable", async () => {
    const dev = { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev" };
    const on = await prepared({ env: dev, req: withMcp });
    expect(flag(on.p.argv, "--permission-prompts")).toBe("host");
    expect(flag(on.p.argv, "--permission-prompt-tool")).toBe("mcp__polvo__permission");
    const off = await prepared({
      env: { ...dev, POLVO_PERMISSION_TOOL: "unavailable" },
      req: withMcp,
    });
    expect(flag(off.p.argv, "--permission-prompts")).toBe("none");
  });

  it("homelab: no sandbox settings, prompts refused, PATH untouched without a build path", async () => {
    const { p, req, settings } = await prepared({ env: { HOME: "/Users/dev" }, req: withMcp });
    expect(settings.sandbox).toBeUndefined();
    expect(settings.autoMemoryEnabled).toBe(false);
    expect(flag(p.argv, "--permission-prompts")).toBe("none");
    expect(p.env.PATH).toBe(req.env.PATH);
  });

  it("a token in the settings wins, and HOME stays the space's", async () => {
    // The test host's secrets keep the real store's leak guard, so this run goes through `start`
    // (spawned inside the loan), as the engine does; `prepare` would hand the token back out.
    const { echo, req } = await echoRun({
      env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev" },
      secrets: { token: TOKEN },
    });
    expect(echo.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    expect(echo.env.HOME).toBe(req.env.HOME);
    expect(echo.argv.join(" ")).not.toContain(TOKEN);
  });

  it("isolated (homelab) without a token: no login is borrowed", async () => {
    const { p, req } = await prepared({ env: { HOME: "/Users/dev", USER: "dev" } });
    expect(p.env.HOME).toBe(req.env.HOME);
    expect(p.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it("settings: extra allowed rules and the permission tool", async () => {
    const host = await createTestHost({
      plugins: [createClaudePlugin()],
      config: {
        claude: {
          binaryPath: FAKE_CLI_PATH,
          extraAllowedTools: "Bash(make:*), Bash(cargo:*)",
          permissionTool: true,
        },
      },
    });
    const req = tempRunRequest({
      mcp: { name: "polvo", url: "http://127.0.0.1:9/mcp", token: "t", tools: [] },
    });
    const p = await host.registry.harness("claude")!.prepare(req);
    expect(p.argv).toEqual(
      expect.arrayContaining([
        "Bash(make:*)",
        "Bash(cargo:*)",
        "--permission-prompt-tool",
        "mcp__polvo__permission",
      ]),
    );
    await p.cleanup();
    removeRunDirs(req);
    await host.dispose();
  });

  it("health reports a missing binary, and the probe never leaves its HOME behind", async () => {
    // A TMPDIR of its own: under `turbo run test` other packages' suites probe Claude in the
    // shared one at the same time, so counting there is a race.
    const saved = process.env.TMPDIR;
    const own = mkdtempSync(join(tmpdir(), "polvo-claude-health-"));
    process.env.TMPDIR = own;
    try {
      const host = await createTestHost({
        plugins: [createClaudePlugin()],
        config: { claude: { binaryPath: "/nonexistent/claude" } },
      });
      const health = await host.kernel.health(host.space.id, "claude");
      expect(health.status).toBe("unavailable");
      await host.dispose();
      expect(readdirSync(own).filter((n: string) => n.startsWith("polvo-claude-probe-"))).toEqual([]);
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
      rmSync(own, { recursive: true, force: true });
    }
  });

  it("test prompt without any sign-in says what to do", async () => {
    const host = await createTestHost({
      plugins: [createClaudePlugin()],
      config: { claude: { binaryPath: FAKE_CLI_PATH } },
    });
    const r = await host.kernel.action(host.space.id, "claude", "testPrompt");
    expect(r.ok).toBe(false);
    expect(r.message).toContain("claude setup-token");
    await host.dispose();
  });
});

// Regression: on the first homelab deploy the token in the `token` secret was returned out of
// `secrets.use`, the real store refused it ("a secret was returned from the callback..."), and
// every run, the health and the test prompt said "not signed in". The test host's secrets now keep
// that guard, so these fail the same way if the token is ever handed back out again.
describe("claude plugin with a stored token, against the guarded secret store", () => {
  /** A stand-in `claude`: a version, and a test prompt answered only when the token is in its env. */
  function tokenCli(): { bin: string; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "polvo-claude-tokencli-"));
    const bin = join(dir, "claude");
    writeFileSync(
      bin,
      [
        "#!/bin/sh",
        'case "$1" in',
        '  --version) echo "2.1.322 (Claude Code)"; exit 0 ;;',
        "  auth) echo '{\"loggedIn\": false}'; exit 0 ;;",
        "esac",
        `[ "$CLAUDE_CODE_OAUTH_TOKEN" = "${TOKEN}" ] || { echo "not signed in" >&2; exit 1; }`,
        `cat "${join(FIXTURES, "deep-check-ok.jsonl")}"`,
        "",
      ].join("\n"),
    );
    chmodSync(bin, 0o755);
    return { bin, dir };
  }

  const hostWith = (bin: string, token: SecretValue | string = { type: "token", value: TOKEN }) =>
    createTestHost({
      plugins: [createClaudePlugin()],
      env: { HOME: "/Users/dev", USER: "dev" },
      secrets: { claude: { token } },
      config: { claude: { binaryPath: bin } },
    });

  it("a run without the model proxy gets the token in its env (sign-in is `token`, not `none`)", async () => {
    const { echo, events } = await echoRun({
      env: { HOME: "/Users/dev", USER: "dev" },
      secrets: { token: { type: "token", value: TOKEN } },
    });
    expect(echo.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it("a proxied run: the grant gets the token's headers, only the run token comes back", async () => {
    const host = await hostWith(FAKE_CLI_PATH);
    try {
      const h = host.registry.harness("claude")!;
      let headers: Record<string, string> = {};
      const token = await h.withUpstreamAuth!((u) => {
        headers = { ...u.headers };
        return "polvo-run-abc";
      });
      expect(token).toBe("polvo-run-abc");
      expect(headers).toEqual({ authorization: `Bearer ${TOKEN}`, "anthropic-beta": OAUTH_BETA });
    } finally {
      await host.dispose();
    }
  });

  it("a grant that returns the credential itself is refused", async () => {
    const host = await hostWith(FAKE_CLI_PATH);
    try {
      const h = host.registry.harness("claude")!;
      await expect(h.withUpstreamAuth!((u) => u)).rejects.toMatchObject({ code: "secret_leak" });
    } finally {
      await host.dispose();
    }
  });

  it("health says signed in with a token", async () => {
    const { bin, dir } = tokenCli();
    const host = await hostWith(bin);
    try {
      const health = await host.kernel.health(host.space.id, "claude");
      expect(health.status).toBe("ok");
      expect(health.message).toContain("with a token");
      expect(JSON.stringify(health)).not.toContain(TOKEN);
    } finally {
      await host.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("health is the same when the model proxy is on (POLVO_MODEL_PROXY unset or on)", async () => {
    const { bin, dir } = tokenCli();
    const host = await createTestHost({
      plugins: [createClaudePlugin()],
      env: { HOME: "/Users/dev", USER: "dev", POLVO_MODEL_PROXY: "on" },
      secrets: { claude: { token: TOKEN } },
      config: { claude: { binaryPath: bin } },
    });
    try {
      expect((await host.kernel.health(host.space.id, "claude")).status).toBe("ok");
    } finally {
      await host.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the test prompt runs signed in with the token", async () => {
    const { bin, dir } = tokenCli();
    const host = await hostWith(bin);
    try {
      const r = await host.kernel.action(host.space.id, "claude", "testPrompt");
      expect(r).toMatchObject({ ok: true });
      expect(r.message).not.toContain("secret was returned");
      expect(JSON.stringify(r)).not.toContain(TOKEN);
    } finally {
      await host.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("billing", () => {
  const API_KEY = "sk-ant-api03-not-a-real-key";
  const SUBSCRIPTION = { billing: "subscription", subscriptionMaxTurns: 20 };

  const hosted = (o: {
    env?: Record<string, string>;
    secrets?: Record<string, SecretValue | string>;
    config?: Record<string, unknown>;
  }) =>
    createTestHost({
      plugins: [createClaudePlugin()],
      env: o.env ?? {},
      secrets: { claude: o.secrets ?? {} },
      config: { claude: { binaryPath: FAKE_CLI_PATH, ...o.config } },
    });

  it("is metered by default", async () => {
    const host = await hosted({ secrets: { token: TOKEN } });
    try {
      expect(host.registry.harness("claude")!.billing).toEqual({ mode: "metered" });
    } finally {
      await host.dispose();
    }
  });

  it("subscription with a setup token or a development login, with its limits", async () => {
    for (const o of [
      { secrets: { token: TOKEN } },
      { env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev" } },
    ]) {
      const host = await hosted({ ...o, config: SUBSCRIPTION });
      try {
        expect(host.registry.harness("claude")!.billing).toEqual({
          mode: "subscription",
          maxTurns: 20,
          timeoutMs: 2 * 60 * 60_000,
        });
      } finally {
        await host.dispose();
      }
    }
  });

  it("an Anthropic API key forces metered", async () => {
    const host = await hosted({ secrets: { token: API_KEY }, config: SUBSCRIPTION });
    try {
      const h = host.registry.harness("claude")!;
      expect(h.billing).toEqual({ mode: "metered", maxTurns: 20, timeoutMs: 2 * 60 * 60_000 });
      expect(JSON.stringify(h.billing)).not.toContain(API_KEY);
    } finally {
      await host.dispose();
    }
  });

  it("a key swapped for an API key since the last check: the uncapped run is refused, then metered", async () => {
    const h = createClaudeHarness({
      bin: FAKE_CLI_PATH,
      auth: fixedAuth({ kind: "token", value: API_KEY }),
      billing: { mode: "subscription" },
      credential: { apiKey: false },
    });
    expect(h.billing?.mode).toBe("subscription");
    const req = tempRunRequest();
    try {
      const { events } = await collectRun(
        await h.start({ ...req, limits: { ...req.limits, maxCostMicrousd: Infinity } }),
      );
      expect(events).toEqual([{ kind: "error", message: API_KEY_NOT_SUBSCRIPTION, fatal: true, retry: false }]);
      expect(JSON.stringify(events)).not.toContain(API_KEY);
      expect(h.billing?.mode).toBe("metered");
    } finally {
      removeRunDirs(req);
    }
  });

  it("F4: an API key first seen at the proxy grant of a subscription run gets no grant, and the run is refused", async () => {
    const h = createClaudeHarness({
      bin: FAKE_CLI_PATH,
      auth: fixedAuth({ kind: "token", value: API_KEY }),
      billing: { mode: "subscription" },
      credential: { apiKey: false },
    });
    // What the engine does: read billing, ask for a grant, then start the run.
    expect(h.billing?.mode).toBe("subscription");
    let granted = false;
    const grant = h.withUpstreamAuth!(() => {
      granted = true;
      return "polvo-run-token";
    });
    await expect(grant).rejects.toThrow(API_KEY_NOT_SUBSCRIPTION);
    await grant.catch((err: unknown) => expect(String(err)).not.toContain(API_KEY));
    expect(granted).toBe(false);
    expect(h.billing?.mode).toBe("metered");
    // The engine starts the run without the proxy (the grant failed): refused, not uncapped.
    const req = tempRunRequest();
    try {
      const { events } = await collectRun(
        await h.start({ ...req, limits: { ...req.limits, maxCostMicrousd: Infinity } }),
      );
      expect(events).toEqual([{ kind: "error", message: API_KEY_NOT_SUBSCRIPTION, fatal: true, retry: false }]);
    } finally {
      removeRunDirs(req);
    }
  });

  it("F4: a proxied uncapped run is refused when the grant already marked the key", async () => {
    const h = createClaudeHarness({
      bin: FAKE_CLI_PATH,
      auth: fixedAuth({ kind: "token", value: API_KEY }),
      billing: { mode: "subscription" },
      credential: { apiKey: false },
    });
    await h.withUpstreamAuth!(() => "t").catch(() => undefined);
    const req = tempRunRequest({ modelProxy: { url: "http://127.0.0.1:4423", token: "polvo-run-x" } });
    try {
      const { events } = await collectRun(
        await h.start({ ...req, limits: { ...req.limits, maxCostMicrousd: Infinity } }),
      );
      expect(events).toEqual([{ kind: "error", message: API_KEY_NOT_SUBSCRIPTION, fatal: true, retry: false }]);
    } finally {
      removeRunDirs(req);
    }
  });

  it("F4: once metered, an API key is granted as before; a setup token on subscription too", async () => {
    for (const [value, billing, credential] of [
      [API_KEY, { mode: "subscription" }, { apiKey: true }],
      [API_KEY, { mode: "metered" }, { apiKey: false }],
      [API_KEY, { mode: "subscription" }, { apiKey: null }],
      [TOKEN, { mode: "subscription" }, { apiKey: false }],
    ] as const) {
      const h = createClaudeHarness({
        bin: FAKE_CLI_PATH,
        auth: fixedAuth({ kind: "token", value }),
        billing,
        credential: { ...credential },
      });
      expect(await h.withUpstreamAuth!(() => "polvo-run-token")).toBe("polvo-run-token");
    }
  });

  it("an uncapped run with a setup token starts, with no --max-budget-usd", async () => {
    const { echo } = await echoRun({
      env: { HOME: "/Users/dev", USER: "dev" },
      secrets: { token: { type: "token", value: TOKEN } },
      req: { limits: { ...DEFAULT_RUN_LIMITS, killGraceMs: 300, maxCostMicrousd: Infinity } },
    });
    expect(echo.argv).not.toContain("--max-budget-usd");
  });
});

describe("fixtures", () => {
  it("hold no personal data", () => {
    for (const name of readdirSync(FIXTURES)) {
      const text = readFileSync(`${FIXTURES}/${name}`, "utf8");
      expect(text, name).not.toMatch(/\/Users\/|nicolas|polvera|company-in-a-box|claude-501/i);
      expect(text, name).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/);
    }
  });
});
