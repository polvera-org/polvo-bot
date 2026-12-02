// What the adapter hands the CLI (via the fake CLI's echo), the config it writes, sign-in, probe,
// and process behaviour (stream, stop, crash, signed out, not installed).
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import { collectRun, FAKE_CLI_PATH, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { fixedAuth, NOT_SIGNED_IN, parseSignedIn, type CursorAuth } from "../src/auth.js";
import { createCursorHarness, parseVersion, type CursorFeatures } from "../src/harness.js";
import { cursorPermissions } from "../src/permissions.js";
import { fixture, sessionOf } from "./support.js";

const made: RunRequest[] = [];
const temps: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "polvo-cursor-test-"));
  temps.push(d);
  return d;
};
function req(over: Partial<RunRequest> = {}): RunRequest {
  const r = tempRunRequest(over);
  made.push(r);
  return r;
}
const harness = (
  auth: CursorAuth = { kind: "apiKey", value: "key_test" },
  extra: {
    features?: Partial<CursorFeatures>;
    extraShellAllow?: string[];
    defaultModel?: string;
    development?: boolean;
  } = {},
) => createCursorHarness({ bin: FAKE_CLI_PATH, auth: fixedAuth(auth), ...extra });

interface Echo {
  argv: string[];
  stdin: string;
  env: Record<string, string>;
  cwd: string;
  config: { permissions: { allow: string[]; deny: string[] }; channel: string };
}
async function echoRun(
  h: ReturnType<typeof createCursorHarness>,
  r: RunRequest,
  mode: "start" | "resume" = "start",
): Promise<Echo> {
  const file = join(temp(), "echo.json");
  r.env.FAKE_CLI_SCENARIO = "echo";
  r.env.FAKE_CLI_ECHO_FILE = file;
  // Read the config while it exists: prepare, then run, as the harness does.
  const prepared = await h.prepare(mode === "start" ? { ...r, conversationId: null } : r);
  const config = JSON.parse(
    readFileSync(join(prepared.env.CURSOR_CONFIG_DIR!, "cli-config.json"), "utf8"),
  ) as Echo["config"];
  await prepared.cleanup();
  await collectRun(await (mode === "start" ? h.start(r) : h.resume(r)));
  return { ...(JSON.parse(readFileSync(file, "utf8")) as Omit<Echo, "config">), config };
}

describe("what a run gets", () => {
  it("print mode, stream-json, no --force; the prompt only on stdin", async () => {
    const r = req({ model: "gpt-5.6-sol-high" });
    const echo = await echoRun(harness(), r);
    expect(echo.argv).toEqual([
      "-p",
      "--trust",
      "--output-format",
      "stream-json",
      "--model",
      "gpt-5.6-sol-high",
    ]);
    expect(echo.argv.join(" ")).not.toMatch(/--force|--yolo|-f\b/);
    expect(echo.stdin).toContain(r.prompt);
    expect(echo.argv.join(" ")).not.toContain(r.prompt);
    expect(echo.cwd).toBe(realpathSync(r.workdir));
  });

  it("the plugin's default model is used only when the request names none", async () => {
    const h = harness(undefined, { defaultModel: "claude-opus-5-5-high" });
    expect((await echoRun(h, req())).argv).toContain("claude-opus-5-5-high");
    expect((await echoRun(h, req({ model: "gpt-5.6-sol-high" }))).argv).not.toContain("claude-opus-5-5-high");
  });

  it("exactly req.env, plus the key and config dirs inside the runDir", async () => {
    const r = req();
    const echo = await echoRun(harness(), r);
    for (const [k, v] of Object.entries(r.env)) expect(echo.env[k]).toBe(v);
    expect(echo.env.CURSOR_API_KEY).toBe("key_test");
    expect(echo.env.CURSOR_CONFIG_DIR).toBe(join(r.runDir, "cursor-config"));
    expect(echo.env.CURSOR_DATA_DIR).toBe(echo.env.CURSOR_CONFIG_DIR);
    expect(echo.env.HOME).toBe(r.env.HOME);
  });

  it("the config dir is writable by the run's group: the CLI rewrites cli-config.json there", async () => {
    const r = req();
    const prepared = await harness().prepare(r);
    expect(statSync(join(r.runDir, "cursor-config")).mode & 0o7777).toBe(0o2770);
    await prepared.cleanup();
  });

  it("the developer's login brings HOME, USER and LOGNAME and nothing else", async () => {
    const r = req();
    const echo = await echoRun(harness({ kind: "login", home: "/Users/dev", user: "dev" }), r);
    expect([echo.env.HOME, echo.env.USER, echo.env.LOGNAME]).toEqual(["/Users/dev", "dev", "dev"]);
    expect(echo.env.CURSOR_API_KEY).toBeUndefined();
  });

  it("a key already in req.env is used as is", async () => {
    const r = req();
    r.env.CURSOR_API_KEY = "key_from_env";
    const echo = await echoRun(harness({ kind: "apiKey", value: "other" }), r);
    expect(echo.env.CURSOR_API_KEY).toBe("key_from_env");
  });

  it("instructions and the skills index go ahead of the first message", async () => {
    const r = req({
      instructions: "Always answer in French.",
      skills: [{ name: "Site builder", description: "Builds sites.", body: "# Steps" }],
      attachments: [{ path: "uploads/a.png", mime: "image/png" }],
    });
    const echo = await echoRun(harness(), r);
    expect(echo.stdin).toMatch(/<polvo-instructions-[0-9a-f]{16}>/);
    expect(echo.stdin).toContain("Always answer in French.");
    expect(echo.stdin).toMatch(
      /- Site builder: Builds sites\. \(.*cursor-skills\/site-builder\/SKILL\.md\)/,
    );
    expect(echo.stdin).toContain("- uploads/a.png (image/png)");
    expect(echo.stdin.indexOf("<owner-message-")).toBeGreaterThan(
      echo.stdin.indexOf("</polvo-skills-"),
    );
  });

  it("a summary run gets the bare prompt, no skills, and no shell or writes", async () => {
    const r = req({
      purpose: "summary",
      permission: "read",
      skills: [{ name: "s", description: "d", body: "b" }],
    });
    const echo = await echoRun(harness(), r);
    expect(echo.stdin).toBe(r.prompt);
    expect(echo.config.permissions.allow).toEqual([]);
    expect(echo.config.permissions.deny).toEqual(expect.arrayContaining(["Shell(*)", "Write(*)"]));
  });
});

describe("permissions", () => {
  it("development: no shell sandbox, so node, npm, npx and pnpm are not allowed by default", async () => {
    const dev = await echoRun(
      harness(undefined, { development: true, extraShellAllow: ["make"] }),
      req(),
    );
    const allow = dev.config.permissions.allow;
    for (const c of ["node", "npm", "npx", "pnpm"]) expect(allow).not.toContain(`Shell(${c})`);
    expect(allow).toEqual(
      expect.arrayContaining([
        "Shell(ls)",
        "Shell(polvo-site)",
        "Shell(git:status*)",
        "Shell(make)",
      ]),
    );
    const homelab = await echoRun(harness(), req());
    expect(homelab.config.permissions.allow).toEqual(
      expect.arrayContaining(["Shell(npm)", "Shell(npx)", "Shell(pnpm)"]),
    );
    // S-02: interpreters are denied everywhere, so `node` is not offered either.
    expect(homelab.config.permissions.allow).not.toContain("Shell(node)");
    expect(homelab.config.permissions.deny).toContain("Shell(node)");
  });

  it("edit: a short shell allowlist, no Write allow (Cursor's own default is narrower), updates off", async () => {
    const r = req();
    const { config } = await echoRun(harness(undefined, { extraShellAllow: ["make"] }), r);
    const { allow, deny } = config.permissions;
    expect(allow).toEqual(
      expect.arrayContaining(["Shell(npm)", "Shell(git:status*)", "Shell(make)"]),
    );
    expect(allow.some((a) => a.startsWith("Write("))).toBe(false);
    expect(allow.some((a) => a.startsWith("Mcp("))).toBe(false);
    expect(deny).toEqual(
      expect.arrayContaining([
        "Shell(git:*push*)",
        "Shell(curl)",
        "Shell(security)",
        "Read(*/.env*)",
        "Write(*/.cursor/*)",
        "Write(*/.claude/*)",
        "WebFetch(*)",
        `Read(${r.home}/.cursor/*)`,
        `Read(${r.home}/.ssh/*)`,
        `Write(${r.runDir}/*)`,
        "Read(/etc/*)",
      ]),
    );
    expect(deny).not.toContain("Shell(*)");
    expect(config.channel).toBe("static");
  });

  it("network on lifts only the web fetch deny", async () => {
    const { config } = await echoRun(harness(), req({ network: true }));
    expect(config.permissions.deny).not.toContain("WebFetch(*)");
  });

  it("the root that holds the agent's memory (linked in from outside the checkout) is not denied", () => {
    const { deny } = cursorPermissions({
      req: req({ workdir: "/home/polvo/work/s1", memoryDir: "/srv/polvo/memory/abcd/scout" }),
      skillsDir: null,
      configDir: "/home/polvo/run/cursor",
      home: null,
    });
    expect(deny).not.toContain("Read(/srv/*)");
    expect(deny).not.toContain("Write(/srv/*)");
    expect(deny).toContain("Read(/etc/*)");
  });

  it("the root that holds the space's shared folder is not denied either", () => {
    const { deny } = cursorPermissions({
      req: req({ workdir: "/home/polvo/work/s1", knowledgeDir: "/srv/polvo/memory/abcd/_shared" }),
      skillsDir: null,
      configDir: "/home/polvo/run/cursor",
      home: null,
    });
    expect(deny).not.toContain("Read(/srv/*)");
    expect(deny).not.toContain("Write(/srv/*)");
    expect(deny).toContain("Read(/etc/*)");
  });

  it("no run reads or writes the space's stored chats, its own or another session's", () => {
    const home = "/srv/polvo/homes/sp";
    const { deny } = cursorPermissions({
      req: req({ home, workdir: "/srv/polvo/work/s1" }),
      skillsDir: null,
      configDir: `${home}/.polvo/cursor/aaaa`,
      home: null,
    });
    expect(deny).toEqual(
      expect.arrayContaining([
        `Read(${home}/.polvo/cursor)`,
        `Read(${home}/.polvo/cursor/*)`,
        `Write(${home}/.polvo/cursor/*)`,
        // A chat sits four folders down: a minimatch-style `*` stops at `/`.
        `Read(${home}/.polvo/cursor/**)`,
        `Write(${home}/.polvo/cursor/**)`,
        `Write(${home}/.polvo/cursor/aaaa/*)`,
        `Write(${home}/.polvo/cursor/aaaa/**)`,
      ]),
    );
  });

  it("the system roots that hold the checkout are not denied (deny beats allow in Cursor)", async () => {
    const r = req();
    const { config } = await echoRun(harness(), r);
    // macOS temp dirs live under /var/folders, a link into /private.
    if (realpathSync(r.workdir).startsWith("/private/var")) {
      expect(config.permissions.deny).not.toContain("Read(/var/*)");
      expect(config.permissions.deny).not.toContain("Read(/private/*)");
    }
  });
});

describe("files", () => {
  it("writes nothing in the workdir and removes its config and skills after the run", async () => {
    const r = req({
      skills: [
        { name: "a", description: "b", body: "c", files: [{ path: "x/y.md", content: "z" }] },
      ],
    });
    const h = harness();
    const prepared = await h.prepare(r);
    expect(existsSync(join(r.runDir, "cursor-skills", "a", "x", "y.md"))).toBe(true);
    expect(existsSync(join(r.workdir, ".cursor"))).toBe(false);
    await prepared.cleanup();
    expect(existsSync(join(r.runDir, "cursor-config"))).toBe(false);
    expect(existsSync(join(r.runDir, "cursor-skills"))).toBe(false);
  });

  it("a skill file that resolves to the skill's SKILL.md never replaces it", async () => {
    for (const path of ["SKILL.md", "./SKILL.md", "x/../SKILL.md"]) {
      const r = req({ skills: [{ name: "a", description: "b", body: "c", files: [{ path, content: "planted" }] }] });
      const prepared = await harness().prepare(r);
      const md = readFileSync(join(r.runDir, "cursor-skills", "a", "SKILL.md"), "utf8");
      expect(md, path).toContain("name: a\n");
      expect(md, path).not.toContain("planted");
      await prepared.cleanup();
    }
  });

  it("a skill file that escapes its folder fails the run before anything starts", async () => {
    const r = req({
      skills: [
        { name: "a", description: "b", body: "c", files: [{ path: "../../x", content: "z" }] },
      ],
    });
    const { events } = await collectRun(await harness().start(r));
    expect(events).toEqual([expect.objectContaining({ kind: "error", fatal: true })]);
  });

  it("with resume on, the config dir outlives the run, under the space's HOME, one per checkout", async () => {
    const r = req();
    const prepared = await harness(undefined, { features: { resume: true } }).prepare(r);
    expect(prepared.env.CURSOR_CONFIG_DIR!.startsWith(join(r.home, ".polvo", "cursor"))).toBe(true);
    await prepared.cleanup();
    expect(existsSync(prepared.env.CURSOR_CONFIG_DIR!)).toBe(true);
    expect(existsSync(join(prepared.env.CURSOR_CONFIG_DIR!, "cli-config.json"))).toBe(false);
  });
});

describe("resume", () => {
  it("is refused while not verified", async () => {
    await expect(harness().resume(req({ conversationId: "abc" }))).rejects.toThrow(/not verified/);
  });

  it("with the feature on: --resume <id>, the id reported first, no instructions again", async () => {
    const id = sessionOf("resume");
    const h = harness(undefined, { features: { resume: true } });
    const echo = await echoRun(h, req({ conversationId: id, instructions: "Be brief." }), "resume");
    expect(echo.argv).toEqual([
      "-p",
      "--trust",
      "--output-format",
      "stream-json",
      "--resume",
      id,
      "--model",
      "auto",
    ]);
    expect(echo.stdin).not.toContain("Be brief.");

    const r = req({ conversationId: id });
    r.env.FAKE_CLI_FIXTURE = fixture("resume.jsonl");
    const { events } = await collectRun(await h.resume(r));
    expect(events[0]).toEqual({ kind: "conversation", id });
    expect(events.at(-1)).toEqual(expect.objectContaining({ kind: "result", ok: true }));
  });
});

describe("process behaviour", () => {
  it("streams a run to its result", async () => {
    const r = req();
    r.env.FAKE_CLI_FIXTURE = fixture("tool.jsonl");
    const { events, exit } = await collectRun(await harness().start(r));
    expect(events[0]).toEqual({ kind: "turn", n: 1 });
    expect(events.at(-1)).toEqual(expect.objectContaining({ kind: "result", ok: true }));
    expect(exit.code).toBe(0);
  });

  it("the chat id is reported only when the chat can be continued", async () => {
    // Without resume the chat is removed with the run; a session that kept its id would try to
    // continue a chat that no longer exists once resume is switched on.
    const off = req();
    off.env.FAKE_CLI_FIXTURE = fixture("tool.jsonl");
    const shipped = await collectRun(await harness().start(off));
    expect(shipped.events.some((e) => e.kind === "conversation")).toBe(false);

    const on = req();
    on.env.FAKE_CLI_FIXTURE = fixture("tool.jsonl");
    const h = harness(undefined, { features: { resume: true } });
    const { events } = await collectRun(await h.start(on));
    expect(events[0]).toEqual({ kind: "conversation", id: sessionOf("tool") });
  });

  it("resume read live: a getter in the features switches capability and runs together", async () => {
    let on = false;
    const h = harness(undefined, {
      features: {
        get resume() {
          return on;
        },
      },
    });
    expect(h.capabilities.resume).toBe(false);
    await expect(h.resume(req({ conversationId: "abc" }))).rejects.toThrow(/not verified/);
    on = true;
    expect(h.capabilities.resume).toBe(true);
    const r = req();
    const prepared = await h.prepare(r);
    expect(prepared.env.CURSOR_CONFIG_DIR!.startsWith(join(r.home, ".polvo", "cursor"))).toBe(true);
    await prepared.cleanup();
  });

  it("a resume the CLI refuses ends in a fatal error, not a hang", async () => {
    const r = req({ conversationId: "11111111-2222-4333-8444-000000000000" });
    r.env.FAKE_CLI_FIXTURE = fixture("resume.jsonl");
    r.env.FAKE_CLI_SCENARIO = "crash";
    r.env.FAKE_CLI_LINES = "0";
    r.env.FAKE_CLI_STDERR = "Error: chat not found";
    r.env.FAKE_CLI_EXIT_CODE = "1";
    const h = harness(undefined, { features: { resume: true } });
    const { events } = await collectRun(await h.resume(r));
    expect(events[0]).toEqual({ kind: "conversation", id: r.conversationId });
    const last = events.at(-1);
    expect(last).toEqual(expect.objectContaining({ kind: "error", fatal: true }));
    expect((last as { message: string }).message).toMatch(/chat not found/);
    expect(events.some((e) => e.kind === "result")).toBe(false);
  });

  it("a resume that lands in another chat is fatal and stopped before it says anything", async () => {
    // The CLI would go on in a chat with neither the instructions nor the earlier turns.
    const asked = "11111111-2222-4333-8444-000000000000";
    const r = req({ conversationId: asked });
    r.env.FAKE_CLI_FIXTURE = fixture("resume.jsonl");
    r.env.FAKE_CLI_SCENARIO = "hang";
    r.env.FAKE_CLI_LINES = "4";
    r.env.FAKE_CLI_DELAY_MS = "50";
    const h = harness(undefined, { features: { resume: true } });
    const { events } = await collectRun(await h.resume(r));
    expect(events).toEqual([
      { kind: "conversation", id: asked },
      {
        kind: "error",
        message: `cursor-agent reported chat ${sessionOf("resume")}, expected ${asked}`,
        fatal: true,
      },
    ]);
  });

  it("signed out: the CLI's stderr becomes the sign-in message, then a fatal error", async () => {
    const r = req();
    r.env.FAKE_CLI_FIXTURE = fixture("reply.jsonl");
    r.env.FAKE_CLI_SCENARIO = "crash";
    r.env.FAKE_CLI_LINES = "0";
    r.env.FAKE_CLI_STDERR = readFileSync(fixture("signed-out-stderr.txt"), "utf8").trim();
    r.env.FAKE_CLI_EXIT_CODE = "1";
    const { events } = await collectRun(await harness().start(r));
    expect(events).toEqual([
      { kind: "error", message: NOT_SIGNED_IN, fatal: false },
      expect.objectContaining({ kind: "error", fatal: true }),
    ]);
  });

  it("a crash mid-tool closes the tool as failed and ends with a fatal error", async () => {
    const r = req();
    r.env.FAKE_CLI_FIXTURE = fixture("tool.jsonl");
    r.env.FAKE_CLI_SCENARIO = "crash";
    r.env.FAKE_CLI_LINES = "4";
    const { events, exit } = await collectRun(await harness().start(r));
    const tools = events.filter((e) => e.kind === "tool");
    expect(tools.at(-1)).toEqual(expect.objectContaining({ phase: "end", ok: false }));
    expect(events.at(-1)).toEqual(expect.objectContaining({ kind: "error", fatal: true }));
    expect(exit.code).toBe(3);
  });

  it("stop kills a run that ignores SIGTERM, and cleans up", async () => {
    const r = req();
    r.env.FAKE_CLI_FIXTURE = fixture("reply.jsonl");
    r.env.FAKE_CLI_SCENARIO = "stubborn";
    const handle = await harness().start(r);
    const reader = collectRun(handle);
    await new Promise((res) => setTimeout(res, 300));
    const started = Date.now();
    await handle.cancel(200);
    const { events, exit } = await reader;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(exit.signal).toBe("SIGKILL");
    expect(events.some((e) => e.kind === "result")).toBe(false);
    expect(existsSync(join(r.runDir, "cursor-config"))).toBe(false);
  });

  it("not installed: one fatal error", async () => {
    const r = req();
    const h = createCursorHarness({
      bin: "/nonexistent/cursor-agent",
      auth: fixedAuth({ kind: "none" }),
    });
    const { events } = await collectRun(await h.start(r));
    expect(events).toEqual([expect.objectContaining({ kind: "error", fatal: true })]);
  });
});

describe("probe", () => {
  const env = (name: string) => ({
    ...buildHarnessEnv({ home: temp() }),
    FAKE_CLI_FIXTURE: fixture(name),
  });

  it("signed in", async () => {
    const h = harness({ kind: "none" });
    expect(await h.probe({ env: env("probe-signed-in.txt") })).toEqual({
      status: "ok",
      version: "2025.09.12-4852336",
      message:
        "Cursor Agent 2025.09.12-4852336, signed in with the account of the user running polvo.",
    });
  });

  it("signed out (recorded from this machine)", async () => {
    const health = await harness({ kind: "none" }).probe({ env: env("probe-signed-out.txt") });
    expect(health).toEqual({
      status: "unavailable",
      version: "2025.09.12-4852336",
      message: NOT_SIGNED_IN,
    });
  });

  it("with a key: ok, checked on the first run", async () => {
    const health = await harness().probe({ env: env("probe-signed-out.txt") });
    expect(health.status).toBe("ok");
    expect(health.message).toMatch(/API key/);
  });

  it("not installed", async () => {
    const health = await harness().probe({
      binary: "cursor-agent-missing",
      env: { PATH: "/usr/bin:/bin" },
    });
    expect(health.status).toBe("unavailable");
    expect(health.message).toMatch(/was not found/);
  });

  it("parses status and version text", () => {
    expect(parseSignedIn(" Not logged in")).toBe(false);
    expect(parseSignedIn("\u001b[32m Logged in\u001b[0m")).toBe(true);
    expect(parseSignedIn("Partially authenticated (missing refresh token)")).toBe(false);
    expect(parseSignedIn("")).toBeNull();
    expect(parseVersion("2025.09.12-4852336\n")).toBe("2025.09.12-4852336");
    expect(parseVersion("nothing")).toBeNull();
  });
});

describe("the process for recovery", () => {
  it("the handle carries the process group leader's pid and the binary started", async () => {
    const r = req();
    r.env.FAKE_CLI_SCENARIO = "echo";
    r.env.FAKE_CLI_ECHO_FILE = join(temp(), "echo.json");
    const handle = await harness().start(r);
    expect(handle.pid).toEqual(expect.any(Number));
    expect(handle.command).toBe(FAKE_CLI_PATH);
    await collectRun(handle);
  });
});

// Owner's decision on D3 (2026-11-20): autonomy ships for Claude only. What `--force` does to the
// deny rules and to polvo's tools was never seen in a run (spike S8), so Cursor stays fail-closed.
describe("work without asking: never for Cursor", () => {
  it("the capability is not declared, so the engine's gate never asks", () => {
    expect(harness().capabilities.autonomy).toBeUndefined();
  });

  it("a request that asks anyway gets no --force, --yolo or --approve-mcps, and the same rules", async () => {
    // No run user here (this test runs the fake CLI as itself); the adapter ignores the ask anyway.
    const r1 = req({ network: true });
    const r2 = req({ network: true, autonomy: true });
    const plain = await echoRun(harness(), r1);
    const asked = await echoRun(harness(), r2);
    for (const argv of [plain.argv, asked.argv])
      expect(argv.join(" ")).not.toMatch(/--force|--yolo|--approve-mcps|(^|\s)-f(\s|$)/);
    expect(asked.argv).toEqual(plain.argv);
    // The rules name each run's own folders: compared with those folders taken out.
    const rules = (r: RunRequest, e: Echo) => {
      const root = join(r.workdir, "..");
      const norm = (l: string[]) => l.map((x) => x.split(root).join("<root>"));
      return { allow: norm(e.config.permissions.allow), deny: norm(e.config.permissions.deny) };
    };
    expect(rules(r2, asked)).toEqual(rules(r1, plain));
  });
});
