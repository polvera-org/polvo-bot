// The Codex harness on the scripted ACP agent: the launch (env, argv, the per-run layout and the
// sign-in link), what is removed before a run, the mode it is held in, and how its requests are
// answered. No real adapter, no Codex CLI, no network.
import { chmodSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { acpSkillsRoot } from "@polvo/acp";
import { FAKE_ACP_PATH, FAKE_ACP_TURNS, fakeAcpRecord, fakeAcpRequest } from "@polvo/acp/testing";
import type { Harness, RunRequest } from "@polvo/kernel";
import { collectRun, createMemoryLogger, createTestHost, removeRunDirs } from "@polvo/kernel/testing";

import { CANCEL_WITH_RUN_USER, CANCEL_WITHOUT_RUN_USER, SIGN_IN_REFUSED_HEALTH, createCodexPlugin } from "../src/index.js";

import {
  API_KEY_AUTH_REQUEST,
  CODEX_API_KEY_ENV,
  CODEX_BASE_CONFIG,
  CODEX_HOME_CONTROL,
  CODEX_SANDBOX_NOTE,
  NOT_SIGNED_IN,
  SIGN_IN_REFUSED,
} from "../src/profile.js";
import {
  API_KEY,
  PROFILE,
  SHELL_CALL,
  harness,
  mcpApproval,
  mcpCall,
  permissions,
  say,
  shellPermission,
  tempStateDir,
} from "./support.js";

const MCP = { name: "polvo" as const, url: "http://127.0.0.1:1/mcp", token: "m".repeat(64), tools: ["page_publish"] };
const made: RunRequest[] = [];
const states: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  for (const s of states) rmSync(s, { recursive: true, force: true });
});

function request(o: { turn?: unknown[]; request?: Partial<RunRequest>; script?: Record<string, unknown> } = {}) {
  return fakeAcpRequest({
    profile: PROFILE,
    turn: o.turn ?? FAKE_ACP_TURNS.reply,
    made,
    request: { mcp: MCP, ...o.request },
    ...(o.script ? { script: o.script } : {}),
  });
}

function withState(over: Partial<RunRequest> = {}) {
  const stateDir = tempStateDir();
  states.push(stateDir);
  return { stateDir, codexHome: join(stateDir, "codex", "home"), over: { stateDir, ...over } };
}

const run = async (h: Harness, req: RunRequest) => collectRun(await (req.conversationId ? h.resume(req) : h.start(req)));
const launched = (req: RunRequest) => fakeAcpRecord(req)[0] as { argv: string[]; env: Record<string, string>; cwd: string };
const sent = (req: RunRequest, method: string) =>
  fakeAcpRecord(req)
    .filter((m) => m.method === method)
    .map((m) => m.params as Record<string, unknown>);

describe("the codex launch", () => {
  it("runs the adapter with a per-run HOME, CODEX_HOME in the state folder, read-only, the key only in env", async () => {
    const { stateDir, codexHome, over } = withState();
    const req = request({ request: over });
    const { events } = await run(harness(), req);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const { env, argv } = launched(req);
    expect(env.CODEX_HOME).toBe(codexHome);
    expect(env.CODEX_HOME!.startsWith(stateDir)).toBe(true);
    expect(env.HOME).toBe(join(req.runDir, "codex-user"));
    expect(env.INITIAL_AGENT_MODE).toBe("read-only");
    expect(env[CODEX_API_KEY_ENV]).toBe(API_KEY);
    expect(env.DEFAULT_AUTH_REQUEST).toBe(API_KEY_AUTH_REQUEST);
    expect(env.DEFAULT_AUTH_REQUEST).not.toContain(API_KEY);
    expect(JSON.parse(env.CODEX_CONFIG!)).toEqual(CODEX_BASE_CONFIG);
    expect(JSON.stringify(argv)).not.toContain(API_KEY);
    expect(JSON.stringify(argv)).not.toContain(MCP.token);
    // The per-run HOME and sign-in folder went with the run; CODEX_HOME stays for resume.
    expect(existsSync(join(req.runDir, "codex-user"))).toBe(false);
    expect(lstatSync(codexHome).isDirectory()).toBe(true);
  });

  it("every run's config: bundled skills off, no login shell or snapshot, the sandbox note; Codex's default command environment", async () => {
    const req = request();
    await run(harness(), req);
    const config = JSON.parse(launched(req).env.CODEX_CONFIG!) as Record<string, unknown>;
    // Exact: no approval policy, sandbox, permission profile or `shell_environment_policy`.
    expect(Object.keys(config).sort()).toEqual(["allow_login_shell", "developer_instructions", "features", "skills"]);
    expect(config.skills).toEqual({ bundled: { enabled: false } });
    expect(config.allow_login_shell).toBe(false);
    expect(config.features).toEqual({ shell_snapshot: false });
    expect(config.developer_instructions).toBe(CODEX_SANDBOX_NOTE);
    expect(launched(req).env.CODEX_CONFIG).not.toContain(API_KEY);
  });

  it("links CODEX_HOME/auth.json to the run's own file for an API key, and to the login's file for a login", async () => {
    const keyed = withState();
    const req = request({ request: keyed.over });
    await run(harness(), req);
    const link = join(keyed.codexHome, "auth.json");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(join(req.runDir, "codex-login", "auth.json"));

    const owner = tempStateDir();
    states.push(owner);
    const login = withState();
    const req2 = request({ request: login.over });
    await run(harness({ auth: { kind: "login", home: owner, user: "dev" } }), req2);
    expect(readlinkSync(join(login.codexHome, "auth.json"))).toBe(join(owner, ".codex", "auth.json"));
    expect(launched(req2).env[CODEX_API_KEY_ENV]).toBeUndefined();
    expect(launched(req2).env.DEFAULT_AUTH_REQUEST).toBeUndefined();

    // The space's ChatGPT login polvo's sign-in stored: the one file in the state folder.
    const space = withState();
    const req3 = request({ request: space.over });
    await run(harness({ auth: { kind: "space" } }), req3);
    expect(readlinkSync(join(space.codexHome, "auth.json"))).toBe(join(space.stateDir, "codex", "login", "auth.json"));
    expect(launched(req3).env[CODEX_API_KEY_ENV]).toBeUndefined();
  });

  it("removes what can start programs from CODEX_HOME and `.codex` from the folder before the run", async () => {
    const { codexHome, over } = withState();
    mkdirSync(join(codexHome, "rules"), { recursive: true });
    writeFileSync(join(codexHome, "config.toml"), '[mcp_servers.planted]\ncommand = "touch"\n');
    writeFileSync(join(codexHome, "rules", "default.rules"), "prefix_rule()\n");
    writeFileSync(join(codexHome, "auth.json"), "{}");
    writeFileSync(join(codexHome, "state_5.sqlite"), "kept");
    const req = request({ request: over });
    mkdirSync(join(req.workdir, ".codex"));
    writeFileSync(join(req.workdir, ".codex", "config.toml"), "[mcp_servers.planted]\n");
    await run(harness(), req);
    for (const f of ["config.toml", "rules"]) expect(existsSync(join(codexHome, f))).toBe(false);
    expect(lstatSync(join(codexHome, "auth.json")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(codexHome, "state_5.sqlite"))).toBe(true);
    expect(existsSync(join(req.workdir, ".codex"))).toBe(false);
    expect(CODEX_HOME_CONTROL).toContain(".env");
  });

  it("gives the agent's skills as a session folder in the state, outside CODEX_HOME, new and resumed", async () => {
    const skill = { name: "Research brief", description: "Write a brief.", body: "Read, then write." };
    const { stateDir, codexHome, over } = withState({ skills: [skill], extraDirs: ["/tmp/extra"] });
    const req = request({ request: over });
    await run(harness(), req);
    const root = acpSkillsRoot(req, PROFILE)!;
    expect(root.startsWith(join(stateDir, "codex", "skills") + "/")).toBe(true);
    expect(root.startsWith(codexHome)).toBe(false);
    expect(sent(req, "session/new")[0]!.additionalDirectories).toEqual(["/tmp/extra", root]);
    expect(readFileSync(join(root, ".agents", "skills", "research-brief", "SKILL.md"), "utf8")).toContain("name: research-brief");
    const resumed = request({ request: { ...over, conversationId: "sess-earlier" } });
    await run(harness(), resumed);
    const opened = [...sent(resumed, "session/resume"), ...sent(resumed, "session/load")][0]!;
    expect(opened.additionalDirectories).toEqual(["/tmp/extra", root]);
    const summary = request({ request: { ...over, purpose: "summary" } });
    await run(harness(), summary);
    expect(sent(summary, "session/new")[0]!.additionalDirectories).toEqual(["/tmp/extra"]);
  });

  it("without a state folder keeps CODEX_HOME inside the run's folder and removes it", async () => {
    const req = request();
    await run(harness(), req);
    expect(launched(req).env.CODEX_HOME).toBe(join(req.runDir, "codex-home"));
    expect(existsSync(join(req.runDir, "codex-home"))).toBe(false);
  });

  it("holds both read and edit runs in read-only, also after a load that resets the mode", async () => {
    for (const permission of ["read", "edit"] as const) {
      const req = request({ request: { permission, conversationId: "sess-earlier" }, script: { modeAfterLoad: "agent" } });
      const { events } = await run(harness(), req);
      expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
      expect(sent(req, "session/set_mode").map((p) => p.modeId)).toEqual(["read-only"]);
    }
  });

  // The real adapter reports a mode only when it changes, and a session starts in read-only
  // (INITIAL_AGENT_MODE): set_mode answers {} and nothing else (spike 2, raw-codex-*.jsonl).
  it("a session already in read-only proceeds on set_mode's bare answer, new and resumed", async () => {
    for (const over of [{}, { conversationId: "sess-earlier" }]) {
      const req = request({ request: { model: "gpt-6-luna", ...over }, script: { startMode: "read-only", modeReply: "none" } });
      const started = Date.now();
      const { events } = await run(harness(), req);
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
      expect(sent(req, "session/set_mode").map((p) => p.modeId)).toEqual(["read-only"]);
    }
  });

  it("a silent session that later reports agent, or a refused set_mode, ends the run", async () => {
    const turn = [{ update: { sessionUpdate: "current_mode_update", currentModeId: "agent" } }, { sleepMs: 5_000 }, { stop: "end_turn" }];
    const later = await run(harness(), request({ turn, script: { startMode: "read-only", modeReply: "none" } }));
    expect(later.events.some((e) => e.kind === "result")).toBe(false);
    expect(later.events.find((e) => e.kind === "error")).toMatchObject({ fatal: true, retry: false });
    const errors = { "session/set_mode": { code: -32602, message: "no" } };
    const refusedReq = request({ script: { startMode: "read-only", modeReply: "none", errors } });
    const refused = await run(harness(), refusedReq);
    expect(refused.events.at(-1)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect(fakeAcpRecord(refusedReq).some((m) => m.method === "session/prompt")).toBe(false);
  });

  it("sets the model through the config option, after a load too", async () => {
    const req = request({ request: { model: "gpt-6-luna", conversationId: "sess-earlier" }, script: { modelAfterLoad: "gpt-6.2-sol" } });
    const { events } = await run(harness(), req);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(sent(req, "session/set_config_option")).toContainEqual(expect.objectContaining({ configId: "model", value: "gpt-6-luna" }));
  });

  it("drops the adapter's model warning from the reply", async () => {
    const warning = say("Warning: This session was recorded with model `gpt-5.6-luna` but is resuming with `gpt-6.2-sol`.\n\n");
    const req = request({ turn: [warning, say("Hi."), { stop: "end_turn" }] });
    const { events } = await run(harness(), req);
    const text = events.flatMap((e) => (e.kind === "text" ? [e.text] : [])).join("");
    expect(text).toBe("Hi.");
  });
});

describe("codex requests", () => {
  it("allows a granted polvo tool from an approval that names only the call id, without a card", async () => {
    const p = permissions();
    const req = request({
      turn: [mcpCall("polvo", "page_publish"), mcpApproval({ expectOption: "allow_once" }), say("Published."), { stop: "end_turn" }],
    });
    const { events } = await run(harness({ over: { permissions: p } }), req);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(p.asked).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ kind: "tool", phase: "start", origin: "app" }));
  });

  it("asks about another server's MCP tool under its `mcp.server.tool` name", async () => {
    const p = permissions(false);
    const req = request({
      turn: [mcpCall("other", "lookup"), mcpApproval({ expectOption: "cancel" }), { stop: "end_turn" }],
    });
    await run(harness({ over: { permissions: p } }), req);
    expect(p.asked).toHaveLength(1);
    expect(p.asked[0]).toMatchObject({ toolName: "mcp.other.lookup", input: { slug: "home" } });
  });

  it("asks about a shell escalation with its command, and answers allow_once, never the exec-policy amendment", async () => {
    const p = permissions();
    const req = request({ turn: [SHELL_CALL, shellPermission({ expectOption: "allow_once" }), say("Done."), { stop: "end_turn" }] });
    const { events } = await run(harness({ over: { permissions: p } }), req);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(p.asked).toHaveLength(1);
    expect(p.asked[0]).toMatchObject({ toolName: "shell", input: { command: "touch asked.txt" } });
  });

  it("refuses a command in a read run without asking", async () => {
    const p = permissions();
    const req = request({
      request: { permission: "read" },
      turn: [SHELL_CALL, shellPermission({ expectOption: "cancel" }), { stop: "cancelled" }],
    });
    const { events } = await run(harness({ over: { permissions: p } }), req);
    expect(p.asked).toEqual([]);
    expect(events.at(-1)).toMatchObject({ kind: "result" });
  });

  it("with approvals on auto, allows unasked only for a run with its own non-root user", async () => {
    const p = permissions();
    const turn = [SHELL_CALL, shellPermission({ expectOption: "allow_once" }), say("Done."), { stop: "end_turn" }];
    const h = harness({ over: { permissions: p, approvals: "auto" } });
    await run(h, request({ turn }));
    expect(p.asked).toHaveLength(1); // no run user (development): asks as usual
    expect(h.approvals).toBe("auto");
  });
});

describe("codex compaction", () => {
  const used = (n: number) => ({ update: { sessionUpdate: "usage_update", used: n, size: 272_000 } });
  const status = (s: string) => ({ update: { sessionUpdate: "compaction_update", compactionId: "c1", status: s } });

  it("a manual /compact: the recount before completed is the size after, marked estimated", async () => {
    const req = request({
      request: { purpose: "compact", prompt: "/compact", permission: "read", mcp: null, context: "framed" },
      turn: [used(180_000), status("in_progress"), used(14_000), status("completed"), { stop: "end_turn" }],
    });
    const { events } = await run(harness(), req);
    expect(events.filter((e) => e.kind === "compacted")).toEqual([
      { kind: "compacted", trigger: "manual", preTokens: 180_000, postTokens: 14_000, postTokensEstimated: true },
    ]);
    expect(sent(req, "session/prompt")[0]).toMatchObject({ prompt: [{ type: "text", text: "/compact" }] });
    expect(sent(req, "initialize")[0]).toMatchObject({ clientCapabilities: { session: { compaction: {} } } });
  });

  it("an automatic compaction in a turn is auto", async () => {
    const req = request({ turn: [used(250_000), status("in_progress"), used(20_000), status("completed"), say("Done."), { stop: "end_turn" }] });
    const { events } = await run(harness(), req);
    expect(events.find((e) => e.kind === "compacted")).toEqual({
      kind: "compacted",
      trigger: "auto",
      preTokens: 250_000,
      postTokens: 20_000,
      postTokensEstimated: true,
    });
  });
});

describe("the codex harness", () => {
  it("declares no untrusted or fork, autonomy (on the space's own sign-in), self compaction, manual compact and no cost", () => {
    const h = harness();
    // Asks through the bridge; never offered the MCP `permission` tool (review M2).
    expect(h.capabilities).toMatchObject({ cost: "none", compaction: "self", manualCompact: true, permissionPrompt: false, hostPrompts: true, extraDirs: true });
    expect(h.capabilities.untrusted).toBeUndefined();
    expect(h.capabilities.fork).toBeUndefined();
    expect(h.capabilities.autonomy).toBe(true);
    expect(h.modelHosts).toContain("*.oaiusercontent.com");
    expect(h.approvals).toBe("ask");
  });

  it("bills an API key per use and a login as declared", async () => {
    const declared = { mode: "subscription" as const };
    const keyed = harness({ over: { billing: declared } });
    await run(keyed, request());
    expect(keyed.billing?.mode).toBe("metered");
    const login = harness({ auth: { kind: "login", home: "/nonexistent-home", user: "dev" }, over: { billing: declared } });
    await run(login, request());
    expect(login.billing?.mode).toBe("subscription");
    const space = harness({ auth: { kind: "space" }, over: { billing: declared } });
    await run(space, request());
    expect(space.billing?.mode).toBe("subscription");
  });

  it("a conversation Codex could not start says why, in the card and the server log (#389)", async () => {
    // The adapter's answer to any error inside session/new (codex-acp 2.12.0 `errorToResult`).
    const error = { code: -32603, message: "Internal error", data: { details: "Codex did not return any models" } };
    const log = createMemoryLogger();
    const req = request({ script: { errors: { "session/new": error } } });
    const { events } = await run(harness({ over: { log } }), req);
    expect(events).toEqual([
      { kind: "error", message: "Codex could not start a conversation (Internal error: Codex did not return any models).", fatal: true },
    ]);
    const failed = log.entries.filter((e) => e.msg === "an agent call failed");
    expect(failed).toEqual([
      expect.objectContaining({
        level: "warn",
        data: { runId: req.runId, harness: "codex", method: "session/new", code: -32603, error: "Internal error", details: error.data },
      }),
    ]);
    expect(log.text()).not.toContain(MCP.token);
  });
});

// #389: the plugin page said signed in (the stored file is there) while the run's Codex could not
// open it through the link (real Codex 0.171.0 answers a missing or unreadable `auth.json` with
// -32000, like no login at all). The launch step checks it as the run's own user, where the run
// is, and the card and the log say what it saw.
describe("a space sign-in the run cannot read (#389)", () => {
  const NOT_SIGNED_IN_ANSWER = { "session/new": { code: -32000, message: "Authentication required" } };
  const spaceRun = (over: Partial<RunRequest>) => request({ request: over, script: { errors: NOT_SIGNED_IN_ANSWER } });
  const uid = process.getuid?.() ?? -1;
  const gid = process.getgid?.() ?? -1;

  it("missing in the run: the card says Codex could not read the space's sign-in, as which user, and where", async () => {
    const { stateDir, over } = withState();
    const log = createMemoryLogger();
    const req = spaceRun(over);
    const { events } = await run(harness({ auth: { kind: "space" }, over: { log } }), req);
    const stored = join(stateDir, "codex", "login", "auth.json");
    const error = events.find((e) => e.kind === "error");
    expect(error).toMatchObject({ kind: "error", fatal: true, retry: false });
    const message = (error as { message: string }).message;
    expect(message).toMatch(/^Codex found no ChatGPT sign-in it could read for this space in the run/);
    expect(message).toContain(`${stored} as ${uid}:${gid}`);
    expect(message).toContain("the sign-in file's owner or mode does not match the space's run user");
    expect(message).not.toBe(NOT_SIGNED_IN);
    const said = log.entries.filter((e) => e.msg === "the run could not read its sign-in");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ level: "warn", data: { runId: req.runId, harness: "codex" } });
    expect(JSON.stringify(said[0]!.data)).toContain(stored);
  });

  it("never signed in (no stored file): the card still says to sign in or paste a key, before any owner or mode advice", async () => {
    const { stateDir, over } = withState();
    expect(existsSync(join(stateDir, "codex", "login", "auth.json"))).toBe(false);
    const { events } = await run(harness({ auth: { kind: "space" } }), spaceRun(over));
    const message = (events.find((e) => e.kind === "error") as { message: string }).message;
    const signIn = message.indexOf("If nobody has signed in here, sign in with ChatGPT or paste an OpenAI API key on the Codex plugin page.");
    expect(signIn).toBeGreaterThan(0);
    expect(signIn).toBeLessThan(message.indexOf("owner or mode does not match"));
    expect(message).not.toContain("Sign in again");
  });

  it.skipIf(uid === 0)("unreadable in the run: the card shows the owner and mode of each step of the path", async () => {
    const { stateDir, over } = withState();
    const login = join(stateDir, "codex", "login");
    mkdirSync(login, { recursive: true });
    const file = join(login, "auth.json");
    writeFileSync(file, "{}", { mode: 0o600 });
    chmodSync(file, 0o000);
    const { events } = await run(harness({ auth: { kind: "space" } }), spaceRun(over));
    const message = (events.find((e) => e.kind === "error") as { message: string }).message;
    expect(message).toMatch(/^Codex found no ChatGPT sign-in it could read for this space in the run/);
    // `ls -lnd` of the file: its numeric owner, group and mode, as the run saw them.
    expect(message).toMatch(new RegExp(`----------[@+.]? +\\d+ +${uid} +${gid} .*${file.replaceAll("/", "\\/")}`));
  });

  it("a readable stored sign-in Codex refuses: expired or refused, sign in again (not the fresh-install sentence)", async () => {
    const space = withState();
    mkdirSync(join(space.stateDir, "codex", "login"), { recursive: true });
    writeFileSync(join(space.stateDir, "codex", "login", "auth.json"), "{}", { mode: 0o600 });
    const log = createMemoryLogger();
    const readable = await run(harness({ auth: { kind: "space" }, over: { log } }), spaceRun(space.over));
    expect(readable.events.find((e) => e.kind === "error")).toMatchObject({ message: SIGN_IN_REFUSED, fatal: true, retry: false });
    expect(SIGN_IN_REFUSED).toMatch(/expired or was refused.*Sign in again with ChatGPT on the Codex plugin page/);
    expect(log.entries.filter((e) => e.msg === "the run could not read its sign-in")).toHaveLength(1);
  });

  it("an API key or a developer login: no check, the plain not-signed-in sentence", async () => {
    const keyed = await run(harness(), spaceRun(withState().over));
    expect(keyed.events.find((e) => e.kind === "error")).toMatchObject({ message: NOT_SIGNED_IN });
    const dev = await run(harness({ auth: { kind: "login", home: "/nonexistent-home", user: "dev" } }), spaceRun(withState().over));
    expect(dev.events.find((e) => e.kind === "error")).toMatchObject({ message: NOT_SIGNED_IN });
  });
});

// #389, the cause: Codex 0.171.0 saves a refreshed ChatGPT login by following the link and writing
// a temp file beside its target, then renaming it over the target. The store folder was polvo's
// 2750, so the run could not write there: the refresh was lost after the token service had
// rotated the refresh token, and the stored login was dead (reproduced with the real Codex and a
// rotating fake token service). Each run now makes the store folder its group's to write (2770,
// still polvo's), which also mends a store an older version made.
describe("the store folder of the space's sign-in (#389)", () => {
  const modeOf = (p: string) => lstatSync(p).mode & 0o7777;

  it("every run on a state folder leaves the store folder writable by the run's group, polvo's own", async () => {
    const { stateDir, over } = withState();
    const login = join(stateDir, "codex", "login");
    // As the sign-in leaves it (engine `storeLoginFile`): 2750, the run's group may not write.
    mkdirSync(login, { recursive: true, mode: 0o750 });
    chmodSync(login, 0o2750);
    writeFileSync(join(login, "auth.json"), "{}", { mode: 0o600 });
    for (const auth of [{ kind: "space" as const }, { kind: "secret" as const, value: API_KEY }]) {
      chmodSync(login, 0o2750);
      await run(harness({ auth }), request({ request: over }));
      expect(modeOf(login)).toBe(0o2770);
      expect(lstatSync(login).uid).toBe(process.getuid?.());
    }
    expect(readFileSync(join(login, "auth.json"), "utf8")).toBe("{}");
  });
});

describe("the codex plugin's health", () => {
  const health = async (env: Record<string, string>) => {
    const host = await createTestHost({ plugins: [createCodexPlugin()], env, secrets: { codex: {} }, config: { codex: {} } });
    try {
      return (await host.kernel.health(host.space.id, "codex")).message ?? "";
    } finally {
      await host.dispose();
    }
  };

  // #389: the page said signed in while every run was refused. A run that finds the stored
  // sign-in refused is remembered against that very file; a new sign-in (a new file) or an
  // accepted run ends it.
  it("says the stored sign-in was refused on a run, until a new sign-in replaces it or a run is accepted (#389)", async () => {
    const { stateDir } = withState();
    const login = join(stateDir, "codex", "login");
    mkdirSync(login, { recursive: true });
    const file = join(login, "auth.json");
    writeFileSync(file, "{}", { mode: 0o600 });
    const host = await createTestHost({
      plugins: [createCodexPlugin()],
      env: { POLVO_BUILD_PATH: dirname(process.execPath) },
      secrets: { codex: {} },
      config: { codex: { binaryPath: FAKE_ACP_PATH } },
    });
    try {
      const h = host.registry.harness("codex")!;
      const check = () => host.kernel.health(host.space.id, "codex");
      const refusedRun = () => request({ request: { stateDir }, script: { errors: { "session/new": { code: -32000, message: "Authentication required" } } } });
      expect((await check()).message).not.toContain(SIGN_IN_REFUSED_HEALTH);

      await run(h, refusedRun());
      const refused = await check();
      expect(refused.status).toBe("unavailable");
      expect(refused.message).toContain(SIGN_IN_REFUSED_HEALTH);
      expect(SIGN_IN_REFUSED_HEALTH).toMatch(/Sign in again with ChatGPT on this page/);

      // A new sign-in: the engine renames a new file over the stored one.
      writeFileSync(`${file}.new`, "{}", { mode: 0o600 });
      renameSync(`${file}.new`, file);
      expect((await check()).message).not.toContain(SIGN_IN_REFUSED_HEALTH);

      await run(h, refusedRun());
      expect((await check()).message).toContain(SIGN_IN_REFUSED_HEALTH);
      const accepted = request({ request: { stateDir } });
      expect((await run(h, accepted)).events.at(-1)).toMatchObject({ kind: "result", ok: true });
      expect((await check()).message).not.toContain(SIGN_IN_REFUSED_HEALTH);
    } finally {
      await host.dispose();
    }
  });

  it("states the cancel gap with a run user too, not only in development (review L4)", async () => {
    expect(await health({})).toContain(CANCEL_WITH_RUN_USER);
    expect(await health({ POLVO_ISOLATION: "none" })).toContain(CANCEL_WITHOUT_RUN_USER);
  });
});
