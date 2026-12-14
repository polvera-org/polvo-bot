// The run's files as the run user finds them under users isolation. Owners given by path are
// recorded, not set (`chown` is mocked), so the test runs as any user; the run user's group is
// this process's group, so the setgid modes polvo sets hold without privileges.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Logger, RunAs, RunRequest } from "@polvo/kernel";
import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { PiError } from "../src/errors.js";
import { gateExtensionSource } from "../src/gate-extension.js";
import {
  conversationIdOf,
  mcpJsonFor,
  piSkillsDirOf,
  resolveSessionPath,
  writePiRunFiles,
} from "../src/files.js";

const chowns = vi.hoisted(() => new Map<string, { uid: number; gid: number }>());
/** Every mode set by path, in order: what a folder was while the next file was written. */
const chmods = vi.hoisted(() => [] as { path: string; mode: number }[]);
/**
 * The files given to another uid, by inode and change time (the mocked chown changes neither): a
 * file made again at the same path, even on a reused inode, is the host's.
 */
const given = vi.hoisted(() => new Set<string>());
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  const fileOf = async (path: string) => {
    const st = await fs.lstat(path, { bigint: true });
    return `${st.dev}:${st.ino}:${st.ctimeNs}`;
  };
  return {
    ...fs,
    chown: async (path: string, uid: number, gid: number) => {
      chowns.set(path, { uid, gid });
      const file = await fileOf(path);
      if (uid !== (process.getuid?.() ?? 0)) given.add(file);
      else given.delete(file);
    },
    // As the kernel does for a host without CAP_FOWNER (the workspace container, #478): only a
    // file's owner may change its mode, so a chmod after the chown to the run user is refused.
    chmod: async (path: string, mode: number) => {
      if (given.has(await fileOf(path)))
        return Promise.reject(
          Object.assign(new Error(`EPERM: operation not permitted, chmod '${path}'`), {
            code: "EPERM",
          }),
        );
      chmods.push({ path, mode });
      return fs.chmod(path, mode);
    },
  };
});

const HOST_UID = process.getuid?.() ?? 0;
/** Another uid than the host's, whatever user the tests run as. */
const RUN_AS = { uid: HOST_UID === 61001 ? 61002 : 61001, gid: process.getgid?.() ?? 0 };
const MCP = {
  name: "polvo" as const,
  url: "http://127.0.0.1:4410/mcp",
  token: "tok-$HOME-!x",
  tools: ["wait"],
};
const PROXY = { url: "http://127.0.0.1:4423", token: "proxy-token" };
/** The headers the gate sets (#367), as the harness hands them over. */
const KEY = { "x-api-key": "sk-ant-run-key" };
const REVIEW = {
  name: "Review a change",
  description: "Use when asked to review a diff.",
  body: "# Review\nRead the diff first.",
  files: [{ path: "refs/checklist.md", content: "- tests" }],
};

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));
beforeEach(() => {
  chowns.clear();
  chmods.length = 0;
  owners.length = 0;
  deletes.length = 0;
  rmFails = null;
  findInert = false;
  warns.length = 0;
});

/** Owners given through the ACP base's `ops` seam (a descriptor, not a path). */
const owners: { uid: number; gid: number }[] = [];
/**
 * The base runs a delete as the run user (`setpriv`), which needs privileges a test does not
 * have: recorded, and `/bin/rm` and `find … -delete` (emptying a per-run folder) done here.
 * `findInert`: the find deletes nothing, as when what is left is no one's the deleter may remove.
 */
const deletes: { bin: string; args: string[]; runAs: RunAs | null }[] = [];
let rmFails: string | null = null;
let findInert = false;
const ops = {
  chown: (_fh: FileHandle, uid: number, gid: number) => {
    owners.push({ uid, gid });
    return Promise.resolve();
  },
  exec: (bin: string, args: string[], o: { runAs?: RunAs | null }) => {
    deletes.push({ bin, args, runAs: o.runAs ?? null });
    if (bin === "/bin/rm" && rmFails !== null)
      return Promise.resolve({ ok: false, code: 1, stdout: "", stderr: rmFails, error: "exit 1" });
    if (bin === "/bin/rm")
      for (const p of args.slice(2)) rmSync(p, { recursive: true, force: true });
    const dir = args[1]!;
    if (bin === "/usr/bin/find" && args.includes("-delete") && !findInert && existsSync(dir))
      for (const e of readdirSync(dir)) rmSync(join(dir, e), { recursive: true, force: true });
    return Promise.resolve({ ok: true, code: 0, stdout: "", stderr: "", error: null });
  },
};
/** What the run's logger warned, with its fields. */
const warns: { obj: unknown; msg: unknown }[] = [];
const log: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: (obj: unknown, msg?: unknown) => {
    warns.push({ obj, msg });
  },
  error: () => undefined,
  child: () => log,
};

function req(over: Partial<RunRequest> = {}, o: { state?: boolean } = {}): RunRequest {
  const r = tempRunRequest({ runAs: RUN_AS, ...over });
  if (o.state ?? true) {
    r.stateDir = join(r.workdir, "..", "state");
    mkdirSync(r.stateDir, { recursive: true });
  }
  made.push(r);
  return r;
}
const mode = (p: string) => statSync(p).mode & 0o7777;
const write = (
  r: RunRequest,
  o: { provider?: "anthropic" | "openai" | "openrouter"; key?: Record<string, string> } = {},
) => writePiRunFiles(r, { provider: o.provider ?? "anthropic", log, ops, key: o.key ?? null });

async function refusal(p: Promise<unknown>): Promise<PiError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PiError);
  return err as PiError;
}

describe("writePiRunFiles: the run's own folders", () => {
  it("HOME and the agent dir in the runDir: the host's, the run's group writing, setgid", async () => {
    const r = req();
    const f = await write(r);
    expect(f.home).toBe(join(r.runDir, "pi-user"));
    expect(f.agentDir).toBe(join(r.runDir, "pi-agent"));
    for (const d of [f.home!, f.agentDir]) {
      expect({ d, mode: mode(d) & 0o2777 }).toEqual({ d, mode: 0o2770 });
      expect({ d, owner: chowns.get(d) }).toEqual({ d, owner: { uid: HOST_UID, gid: RUN_AS.gid } });
    }
    expect(readdirSync(f.home!)).toEqual([]);
  });

  it("the agent dir is sticky: the run user cannot remove or replace the host's files in it", async () => {
    const f = await write(req());
    expect(mode(f.agentDir)).toBe(0o3770);
  });

  it("pi's bin folder (`<agent dir>/bin`, first on its commands' PATH): empty, the host's, the run's group reading only", async () => {
    const r = req({ mcp: MCP, modelProxy: PROXY });
    const f = await write(r);
    const bin = join(f.agentDir, "bin");
    expect(readdirSync(bin)).toEqual([]);
    expect(mode(bin)).toBe(0o2750);
    expect(chowns.get(bin)).toEqual({ uid: HOST_UID, gid: RUN_AS.gid });
    expect(mode(f.agentDir)).toBe(0o3770);
  });

  it("the agent dir opens to the run's group only once bin and the host's files are in it", async () => {
    const f = await write(req({ mcp: MCP, modelProxy: PROXY, instructions: "Be brief." }));
    const at = (path: string, m: number) =>
      chmods.findIndex((c) => c.path === path && c.mode === m);
    const opened = at(f.agentDir, 0o3770);
    expect(opened).toBeGreaterThan(-1);
    // Before it opens, the agent dir is the host's alone: nothing of the run's group can make
    // `bin` first, or put anything beside the host's files.
    expect(chmods.filter((c) => c.path === f.agentDir).map((c) => c.mode)).toEqual([0o3770]);
    for (const [path, m] of [
      [join(f.agentDir, "bin"), 0o2750],
      [f.modelsFile!, 0o640],
      [f.mcpFile!, 0o600],
      [f.systemFile!, 0o640],
    ] as const)
      expect({ path, before: at(path, m) < opened }).toEqual({ path, before: true });
  });

  it("the extension folder: the host's, the run's group reading only, with the gate in it", async () => {
    const r = req();
    const f = await write(r);
    expect(f.extDir).toBe(join(r.runDir, "pi-ext"));
    expect(mode(f.extDir)).toBe(0o2750);
    expect(chowns.get(f.extDir)).toEqual({ uid: HOST_UID, gid: RUN_AS.gid });
    expect(f.gateFile).toBe(join(f.extDir, "gate.mjs"));
    expect(readdirSync(f.extDir)).toEqual(["gate.mjs"]);
    expect(readFileSync(f.gateFile, "utf8")).toBe(gateExtensionSource());
    expect(mode(f.gateFile)).toBe(0o640);
    expect(chowns.get(f.gateFile)).toEqual({ uid: HOST_UID, gid: RUN_AS.gid });
  });

  it("models.json: the host's, the run's group reading (#313), pointing at the proxy, no token", async () => {
    const r = req({ modelProxy: PROXY });
    const f = await write(r);
    expect(f.modelsFile).toBe(join(r.runDir, "pi-agent", "models.json"));
    expect(mode(f.modelsFile!)).toBe(0o640);
    expect(chowns.get(f.modelsFile!)).toEqual({ uid: HOST_UID, gid: RUN_AS.gid });
    const text = readFileSync(f.modelsFile!, "utf8");
    expect(JSON.parse(text)).toEqual({
      providers: { anthropic: { baseUrl: PROXY.url, apiKey: "polvo-gate-sets-the-key" } },
    });
    expect(text).not.toContain(PROXY.token);
  });

  it("declares a custom OpenRouter id in the run's models.json", async () => {
    const r = req({ modelProxy: PROXY });
    const files = await writePiRunFiles(r, {
      provider: "openrouter",
      models: [{ id: "vendor/custom", name: "Custom", tier: "balanced" }],
    });
    expect(
      JSON.parse(readFileSync(files.modelsFile!, "utf8")).providers.openrouter.models,
    ).toContainEqual(expect.objectContaining({ id: "vendor/custom", api: "openai-completions" }));
  });

  it("no proxy and no key, no models.json", async () => {
    const f = await write(req());
    expect(f.modelsFile).toBeNull();
    expect(existsSync(join(f.agentDir, "models.json"))).toBe(false);
  });

  it("no proxy, a key: models.json gives pi's built-in provider the placeholder key, never the key", async () => {
    const r = req();
    const f = await write(r, { key: KEY });
    expect(f.modelsFile).toBe(join(r.runDir, "pi-agent", "models.json"));
    expect(mode(f.modelsFile!)).toBe(0o640);
    const text = readFileSync(f.modelsFile!, "utf8");
    expect(JSON.parse(text)).toEqual({
      providers: { anthropic: { apiKey: "polvo-gate-sets-the-key" } },
    });
    expect(text).not.toContain("sk-ant");
  });

  it("a proxy run without a provider is refused before anything is written", async () => {
    const r = req({ modelProxy: PROXY });
    const err = await refusal(writePiRunFiles(r, { provider: null, log, ops }));
    expect(err.code).toBe("provider");
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  it("mcp.json: the run user's alone, polvo's server over HTTP with its bearer token, tools declared", async () => {
    const r = req({ mcp: MCP });
    const f = await write(r);
    expect(f.mcpFile).toBe(join(r.runDir, "pi-agent", "mcp.json"));
    expect(mode(f.mcpFile!)).toBe(0o600);
    expect(chowns.get(f.mcpFile!)).toEqual(RUN_AS);
    expect(readFileSync(f.mcpFile!, "utf8")).toBe(mcpJsonFor(MCP));
  });

  it("mcpJsonFor: `$` and a leading `!` are escaped, so pi sends the token as written (checked on 1.8.0)", () => {
    expect(JSON.parse(mcpJsonFor(MCP))).toEqual({
      mcpServers: {
        polvo: {
          url: MCP.url,
          headers: { Authorization: "Bearer tok-$$HOME-!x" },
          exposure: "direct",
        },
      },
    });
  });

  it("no mcp, no mcp.json", async () => {
    expect((await write(req())).mcpFile).toBeNull();
  });

  it("system.md: the instructions, the host's, the run's group reading", async () => {
    const r = req({ instructions: "Be brief.\n" });
    const f = await write(r);
    expect(f.systemFile).toBe(join(r.runDir, "pi-agent", "system.md"));
    expect(readFileSync(f.systemFile!, "utf8")).toBe("Be brief.\n");
    expect(mode(f.systemFile!)).toBe(0o640);
    expect(chowns.get(f.systemFile!)).toEqual({ uid: HOST_UID, gid: RUN_AS.gid });
  });

  it("blank instructions: no system.md", async () => {
    expect((await write(req({ instructions: "  \n" }))).systemFile).toBeNull();
  });

  it("without a run user nothing is re-owned", async () => {
    const r = req({ runAs: null, mcp: MCP, modelProxy: PROXY });
    await write(r);
    expect(chowns.size).toBe(0);
    expect(owners).toEqual([]);
  });

  it("two runs of one space at once get disjoint folders; the shared ones are the same", async () => {
    const a = req({ mcp: MCP, modelProxy: PROXY });
    const b: RunRequest = {
      ...req({ mcp: { ...MCP, token: "other" }, modelProxy: PROXY }),
      stateDir: a.stateDir!,
    };
    const [fa, fb] = await Promise.all([write(a), write(b, { provider: "openai" })]);
    for (const k of ["home", "agentDir", "extDir", "modelsFile", "mcpFile"] as const)
      expect(fa[k]).not.toBe(fb[k]);
    expect(fa.sessionsDir).toBe(fb.sessionsDir);
    const providersOf = (path: string) =>
      Object.keys((JSON.parse(readFileSync(path, "utf8")) as { providers: object }).providers);
    expect(providersOf(fa.modelsFile!)).toEqual(["anthropic"]);
    expect(providersOf(fb.modelsFile!)).toEqual(["openai"]);
    expect(readFileSync(fa.mcpFile!, "utf8")).toContain("Bearer tok-$$HOME-!x");
    expect(readFileSync(fb.mcpFile!, "utf8")).toContain("Bearer other");
  });

  it("never touches the user's ~/.pi", async () => {
    const r = req({ mcp: MCP, modelProxy: PROXY, skills: [REVIEW] });
    const f = await write(r);
    for (const p of [f.home!, f.agentDir, f.extDir, f.sessionsDir, f.skillsDir!])
      expect(
        resolve(p).startsWith(resolve(r.runDir)) || resolve(p).startsWith(resolve(r.stateDir!)),
      ).toBe(true);
    expect(existsSync(join(r.home, ".pi"))).toBe(false);
  });
});

describe("writePiRunFiles: a computer run", () => {
  const computer = (over: Partial<RunRequest> = {}) =>
    req({ computer: { box: true, credential: true }, autonomy: true, mcp: MCP, ...over });

  it("keeps the computer's HOME: no `pi-user`, and cleanup leaves HOME as it was", async () => {
    const r = computer();
    writeFileSync(join(r.home, ".gitconfig"), "[user]\n");
    const f = await write(r);
    expect(f.home).toBeNull();
    expect(existsSync(join(r.runDir, "pi-user"))).toBe(false);
    deletes.length = 0;
    await f.cleanup();
    expect(readFileSync(join(r.home, ".gitconfig"), "utf8")).toBe("[user]\n");
    expect(deletes.flatMap((d) => d.args)).not.toContain(r.home);
    expect(existsSync(f.agentDir)).toBe(false);
  });

  it("the same empty bin folder, the host's, in the sticky agent dir", async () => {
    const f = await write(computer());
    const bin = join(f.agentDir, "bin");
    expect(readdirSync(bin)).toEqual([]);
    expect(mode(bin)).toBe(0o2750);
    expect(chowns.get(bin)).toEqual({ uid: HOST_UID, gid: RUN_AS.gid });
    expect(mode(f.agentDir)).toBe(0o3770);
  });

  it("a summary or untrusted run with `computer.box` is not a computer run: its own HOME", async () => {
    for (const over of [{ purpose: "summary" as const }, { purpose: "compact" as const }, { profile: "untrusted" as const }]) {
      const r = computer(over);
      const f = await write(r);
      expect(f.home).toBe(join(r.runDir, "pi-user"));
      await f.cleanup();
    }
  });
});

describe("writePiRunFiles: sessions", () => {
  it("live in the space's state folder: the host's, the run's group writing", async () => {
    const r = req();
    const f = await write(r);
    expect(f.sessionsDir).toBe(join(resolve(r.stateDir!), "pi", "sessions"));
    expect(mode(f.sessionsDir)).toBe(0o2770);
    expect(chowns.get(f.sessionsDir)).toEqual({ uid: HOST_UID, gid: RUN_AS.gid });
    expect(mode(join(r.stateDir!, "pi"))).toBe(0o2750);
  });

  it("are kept by cleanup, with what is in them", async () => {
    const r = req();
    const f = await write(r);
    writeFileSync(join(f.sessionsDir, "s.jsonl"), "{}\n");
    await f.cleanup();
    expect(readFileSync(join(f.sessionsDir, "s.jsonl"), "utf8")).toBe("{}\n");
  });

  it("a fork gets its own sessions folder in the run's, removed with it", async () => {
    const r = req({ conversationId: "earlier.jsonl", fork: true });
    const f = await write(r);
    expect(f.forkSessionsDir).toBe(join(r.runDir, "pi-sessions"));
    expect(f.sessionsDir).toBe(join(resolve(r.stateDir!), "pi", "sessions"));
    expect(mode(f.forkSessionsDir!)).toBe(0o2770);
    expect(chowns.get(f.forkSessionsDir!)).toEqual({ uid: HOST_UID, gid: RUN_AS.gid });
    writeFileSync(join(f.forkSessionsDir!, "copy.jsonl"), "{}\n");
    await f.cleanup();
    expect(existsSync(f.forkSessionsDir!)).toBe(false);
    expect(existsSync(f.sessionsDir)).toBe(true);
  });

  it("no fork, or no state folder: no fork folder", async () => {
    expect((await write(req({ conversationId: "earlier.jsonl" }))).forkSessionsDir).toBeNull();
    expect((await write(req({ fork: true }))).forkSessionsDir).toBeNull();
    const none = await write(
      req({ conversationId: "earlier.jsonl", fork: true }, { state: false }),
    );
    expect(none.forkSessionsDir).toBeNull();
  });

  it("without a state folder: the run's own, removed with it", async () => {
    const r = req({}, { state: false });
    const f = await write(r);
    expect(f.sessionsDir).toBe(join(r.runDir, "pi-sessions"));
    expect(mode(f.sessionsDir)).toBe(0o2770);
    await f.cleanup();
    expect(existsSync(f.sessionsDir)).toBe(false);
  });
});

describe("resolveSessionPath", () => {
  const dirOf = async () => (await write(req())).sessionsDir;

  it("a session file under the folder, as a path relative to it", async () => {
    const dir = await dirOf();
    mkdirSync(join(dir, "--work--"));
    expect(await resolveSessionPath(dir, "--work--/2026-12-07_abc.jsonl")).toBe(
      join(dir, "--work--", "2026-12-07_abc.jsonl"),
    );
    expect(await resolveSessionPath(dir, "abc.jsonl")).toBe(join(dir, "abc.jsonl"));
  });

  it("refuses a way out: .., absolute, empty, NUL, not a .jsonl file", async () => {
    const dir = await dirOf();
    for (const id of [
      "../x.jsonl",
      "a/../../x.jsonl",
      "/etc/passwd",
      "",
      "a\0.jsonl",
      "a/..",
      ".",
      "x.json",
      "dir/",
    ]) {
      const err = await refusal(resolveSessionPath(dir, id));
      expect({ id, code: err.code }).toEqual({ id, code: "bad_path" });
    }
  });

  it("refuses a link that leads out of the folder, for the file and for a folder on the way", async () => {
    const dir = await dirOf();
    const outside = join(dir, "..", "..", "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "s.jsonl"), "{}\n");
    symlinkSync(join(outside, "s.jsonl"), join(dir, "link.jsonl"));
    symlinkSync(outside, join(dir, "linkdir"));
    expect((await refusal(resolveSessionPath(dir, "link.jsonl"))).code).toBe("bad_path");
    expect((await refusal(resolveSessionPath(dir, "linkdir/s.jsonl"))).code).toBe("bad_path");
    expect((await refusal(resolveSessionPath(dir, "linkdir/new.jsonl"))).code).toBe("bad_path");
  });

  it("allows a link that stays inside", async () => {
    const dir = await dirOf();
    writeFileSync(join(dir, "real.jsonl"), "{}\n");
    symlinkSync(join(dir, "real.jsonl"), join(dir, "alias.jsonl"));
    expect(await resolveSessionPath(dir, "alias.jsonl")).toBe(join(dir, "alias.jsonl"));
  });

  it("conversationIdOf is its inverse, and refuses a file outside the folder", async () => {
    const dir = await dirOf();
    expect(conversationIdOf(dir, join(dir, "--w--", "a.jsonl"))).toBe("--w--/a.jsonl");
    expect(() => conversationIdOf(dir, join(dir, "..", "a.jsonl"))).toThrow(PiError);
    expect(() => conversationIdOf(dir, "relative/a.jsonl")).toThrow(PiError);
  });
});

describe("writePiRunFiles: skills", () => {
  it("live in `pi/skills/<hash>`, one folder per skill, the host's, the run's group reading", async () => {
    const r = req({ skills: [REVIEW] });
    const f = await write(r);
    expect(f.skillsDir).toMatch(new RegExp(`^${resolve(r.stateDir!)}/pi/skills/[0-9a-f]{32}$`));
    expect(piSkillsDirOf(r)).toBe(f.skillsDir);
    // `--skill <dir>` takes a folder of skill folders (pi 1.8.0, checked on a loopback fake).
    expect(readdirSync(f.skillsDir!)).toEqual(["review-a-change"]);
    expect(readFileSync(join(f.skillsDir!, "review-a-change", "SKILL.md"), "utf8")).toContain(
      "name: review-a-change",
    );
    expect(
      readFileSync(join(f.skillsDir!, "review-a-change", "refs", "checklist.md"), "utf8"),
    ).toBe("- tests");
    expect(mode(join(r.stateDir!, "pi", "skills"))).toBe(0o2710);
    expect(mode(f.skillsDir!)).toBe(0o2750);
    expect(owners.length).toBeGreaterThan(0);
    expect(owners.every((o) => o.uid === HOST_UID && o.gid === RUN_AS.gid)).toBe(true);
  });

  it("the same skills, the same folder; other skills, another", async () => {
    const a = req({ skills: [REVIEW] });
    const b: RunRequest = { ...req({ skills: [REVIEW] }), stateDir: a.stateDir! };
    const c: RunRequest = {
      ...req({ skills: [{ ...REVIEW, body: "changed" }] }),
      stateDir: a.stateDir!,
    };
    const [fa, fb, fc] = [await write(a), await write(b), await write(c)];
    expect(fa.skillsDir).toBe(fb.skillsDir);
    expect(fc.skillsDir).not.toBe(fa.skillsDir);
  });

  it("kept by cleanup", async () => {
    const f = await write(req({ skills: [REVIEW] }));
    await f.cleanup();
    expect(existsSync(join(f.skillsDir!, "review-a-change", "SKILL.md"))).toBe(true);
  });

  it("none for a summary or an untrusted run, or an agent without skills", async () => {
    expect((await write(req({ skills: [REVIEW], purpose: "summary" }))).skillsDir).toBeNull();
    expect((await write(req({ skills: [REVIEW], profile: "untrusted" }))).skillsDir).toBeNull();
    expect((await write(req({ skills: [] }))).skillsDir).toBeNull();
  });

  it("without a state folder: the run's own copy in `pi-skills`, removed with the run", async () => {
    const r = req({ skills: [REVIEW] }, { state: false });
    const f = await write(r);
    expect(f.skillsDir).toBe(join(r.runDir, "pi-skills"));
    expect(readFileSync(join(f.skillsDir!, "review-a-change", "SKILL.md"), "utf8")).toContain(
      "Read the diff first.",
    );
    expect(mode(f.skillsDir!)).toBe(0o2750);
    expect(mode(join(f.skillsDir!, "review-a-change", "SKILL.md"))).toBe(0o640);
    expect(chowns.get(join(f.skillsDir!, "review-a-change", "SKILL.md"))).toEqual({
      uid: HOST_UID,
      gid: RUN_AS.gid,
    });
    await f.cleanup();
    expect(existsSync(f.skillsDir!)).toBe(false);
  });

  it("refuses a bundled file that escapes its skill folder, leaving none of the run's files", async () => {
    const r = req({
      skills: [{ ...REVIEW, files: [{ path: "../../x", content: "x" }] }],
      mcp: MCP,
    });
    const err = await refusal(write(r));
    expect(err.code).toBe("bad_path");
    expect(readdirSync(r.runDir)).toEqual([]);
  });
});

describe("writePiRunFiles: control files", () => {
  it("removes `.pi` from the workdir and every extra folder before the run, and says what it removed", async () => {
    const r = req();
    const extra = join(r.workdir, "..", "extra");
    mkdirSync(join(extra, ".pi", "extensions"), { recursive: true });
    mkdirSync(join(r.workdir, ".pi"));
    writeFileSync(join(r.workdir, ".pi", "settings.json"), "{}");
    writeFileSync(join(r.workdir, "keep.txt"), "x");
    const f = await write({ ...r, extraDirs: [extra] });
    expect(existsSync(join(r.workdir, ".pi"))).toBe(false);
    expect(existsSync(join(extra, ".pi"))).toBe(false);
    expect(existsSync(join(r.workdir, "keep.txt"))).toBe(true);
    expect([...f.stripped].sort()).toEqual([join(extra, ".pi"), join(r.workdir, ".pi")].sort());
    // As the run user, whose tree it is.
    const rms = deletes.filter((d) => d.bin === "/bin/rm");
    expect(rms.map((d) => d.args.at(-1)).sort()).toEqual(
      [join(extra, ".pi"), join(r.workdir, ".pi")].sort(),
    );
    expect(rms.every((d) => d.runAs === RUN_AS)).toBe(true);
  });

  it("a `.pi` that cannot be removed refuses the run, writing nothing", async () => {
    const r = req({ mcp: MCP });
    mkdirSync(join(r.workdir, ".pi"));
    rmFails = "rm: Permission denied";
    const err = await refusal(write(r));
    expect(err.code).toBe("refused_run");
    expect(err.message).toContain("Permission denied");
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  it("a `.pi` link is removed itself, never what it points at", async () => {
    const r = req();
    const target = join(r.workdir, "..", "target");
    mkdirSync(target);
    writeFileSync(join(target, "f"), "x");
    symlinkSync(target, join(r.workdir, ".pi"));
    await write(r);
    expect(existsSync(join(r.workdir, ".pi"))).toBe(false);
    expect(readFileSync(join(target, "f"), "utf8")).toBe("x");
  });

  it("nothing to remove: nothing reported", async () => {
    expect((await write(req())).stripped).toEqual([]);
  });
});

describe("writePiRunFiles: the key file (#367)", () => {
  it("the run user's alone (0600), in a folder of the host's the run's group may write in (not sticky), so the gate can remove it", async () => {
    const r = req({ modelProxy: PROXY });
    const f = await write(r, { key: KEY });
    expect(f.keyFile).toBe(join(r.runDir, "pi-key", "key.json"));
    const dir = join(r.runDir, "pi-key");
    expect(readdirSync(dir)).toEqual(["key.json"]);
    expect(mode(dir)).toBe(0o2770);
    expect(chowns.get(dir)).toEqual({ uid: HOST_UID, gid: RUN_AS.gid });
    expect(mode(f.keyFile!)).toBe(0o600);
    expect(chowns.get(f.keyFile!)).toEqual(RUN_AS);
    expect(JSON.parse(readFileSync(f.keyFile!, "utf8"))).toEqual({ headers: KEY });
  });

  it("nowhere else: not in the agent dir, the extension folder or HOME", async () => {
    const r = req({ modelProxy: PROXY, mcp: MCP, instructions: "Be brief." });
    const f = await write(r, { key: KEY });
    for (const d of [f.agentDir, f.extDir, f.home!])
      for (const name of readdirSync(d, { recursive: true }) as string[]) {
        const p = join(d, name);
        if (statSync(p).isFile())
          expect({ p, key: readFileSync(p, "utf8").includes("sk-ant-run-key") }).toEqual({
            p,
            key: false,
          });
      }
  });

  it("without a key, no key file", async () => {
    const r = req({ modelProxy: PROXY });
    const f = await write(r);
    expect(f.keyFile).toBeNull();
    expect(existsSync(join(r.runDir, "pi-key"))).toBe(false);
  });

  it("removed by cleanup when the gate never took it", async () => {
    const r = req({ modelProxy: PROXY });
    const f = await write(r, { key: KEY });
    await f.cleanup();
    expect(existsSync(join(r.runDir, "pi-key"))).toBe(false);
  });

  it("one an earlier attempt left is removed first, never reused", async () => {
    const r = req({ modelProxy: PROXY });
    mkdirSync(join(r.runDir, "pi-key"));
    writeFileSync(join(r.runDir, "pi-key", "key.json"), '{"headers":{"x-api-key":"old"}}');
    const f = await write(r, { key: KEY });
    expect(JSON.parse(readFileSync(f.keyFile!, "utf8"))).toEqual({ headers: KEY });
  });
});

describe("cleanup", () => {
  it("removes the run's folders only, and a second call is a no-op", async () => {
    const r = req({ mcp: MCP, modelProxy: PROXY, skills: [REVIEW] });
    const f = await write(r);
    writeFileSync(join(f.home!, "note"), "x");
    writeFileSync(join(f.extDir, "gate.mjs"), "export default () => {}");
    await f.cleanup();
    for (const p of [f.home!, f.agentDir, join(f.agentDir, "bin"), f.extDir])
      expect({ p, there: existsSync(p) }).toEqual({ p, there: false });
    expect(existsSync(f.sessionsDir)).toBe(true);
    expect(existsSync(f.skillsDir!)).toBe(true);
    expect(existsSync(r.runDir)).toBe(true);
    await expect(f.cleanup()).resolves.toBeUndefined();
  });

  it("what an earlier attempt of the run left is replaced, not reused", async () => {
    const r = req({ mcp: MCP });
    const first = await write(r);
    writeFileSync(join(first.home!, "planted"), "x");
    writeFileSync(join(first.extDir, "gate.mjs"), "old");
    const again = await write(r);
    expect(readdirSync(again.home!)).toEqual([]);
    expect(readdirSync(again.extDir)).toEqual(["gate.mjs"]);
    expect(readFileSync(again.gateFile, "utf8")).toBe(gateExtensionSource());
  });

  it("what the run user made in its folders is emptied as that user first, then by the host, then the folder goes", async () => {
    const r = req({ mcp: MCP });
    const f = await write(r);
    // The agent's shell, as the run user: folders the host cannot write in under users isolation.
    mkdirSync(join(f.home!, ".npm", "_cacache"), { recursive: true });
    writeFileSync(join(f.home!, ".npm", "_cacache", "index"), "x");
    mkdirSync(join(f.agentDir, "sessions-cache"));
    deletes.length = 0;
    await f.cleanup();
    const finds = deletes.filter((d) => d.bin === "/usr/bin/find");
    const empty = (p: string) => ["-P", p, "-xdev", "-mindepth", "1", "-delete"];
    expect(finds).toEqual(
      [f.home!, f.agentDir, f.extDir].flatMap((p) => [
        { bin: "/usr/bin/find", args: empty(p), runAs: RUN_AS },
        { bin: "/usr/bin/find", args: empty(p), runAs: null },
      ]),
    );
    for (const p of [f.home!, f.agentDir, f.extDir])
      expect({ p, there: existsSync(p) }).toEqual({ p, there: false });
    expect(warns).toEqual([]);
  });

  it("an earlier attempt's folder emptied as the run user before the run, the same way", async () => {
    const r = req();
    const first = await write(r);
    mkdirSync(join(first.home!, ".cache", "pi"), { recursive: true });
    deletes.length = 0;
    const again = await write(r);
    const args = ["-P", first.home!, "-xdev", "-mindepth", "1", "-delete"];
    expect(deletes.filter((d) => d.bin === "/usr/bin/find").slice(0, 2)).toEqual([
      { bin: "/usr/bin/find", args, runAs: RUN_AS },
      { bin: "/usr/bin/find", args, runAs: null },
    ]);
    expect(readdirSync(again.home!)).toEqual([]);
  });

  it("an earlier attempt's folder that cannot be removed refuses the run", async () => {
    const r = req();
    const first = await write(r);
    mkdirSync(join(first.home!, ".npm"));
    findInert = true;
    const err = await refusal(write(r));
    expect(err.code).toBe("refused_run");
    expect(err.message).toContain(first.home!);
    expect(existsSync(join(first.home!, ".npm"))).toBe(true);
  });

  it("a cleanup that cannot remove a folder resolves, logs it and still removes the others", async () => {
    // No instructions: the agent dir holds only its empty bin, taken out here; without its gate
    // the extension folder holds nothing either, so only HOME is left to the inert find.
    const r = req({ instructions: "" });
    const f = await write(r);
    rmSync(join(f.agentDir, "bin"), { recursive: true });
    rmSync(f.gateFile);
    mkdirSync(join(f.home!, ".npm"));
    findInert = true;
    await expect(f.cleanup()).resolves.toBeUndefined();
    expect(existsSync(join(f.home!, ".npm"))).toBe(true);
    expect(existsSync(f.agentDir)).toBe(false);
    expect(existsSync(f.extDir)).toBe(false);
    expect(warns).toHaveLength(1);
    expect(warns[0]!.msg).toBe("pi per-run folder not removed");
    expect(warns[0]!.obj).toMatchObject({ runId: r.runId, path: f.home! });
    expect((warns[0]!.obj as { err?: unknown }).err).toBeInstanceOf(Error);
  });

  it("a write that fails half way keeps its own error when the folders cannot be removed", async () => {
    const r = req({ mcp: MCP });
    writeFileSync(join(r.stateDir!, "pi"), "not a folder");
    findInert = true;
    const err = await refusal(write(r));
    expect(err.code).toBe("refused_run");
    expect(err.message).toContain("is not a folder");
    // mcp.json kept the agent dir from going, gate.mjs the extension folder; logged, not thrown.
    expect(warns.map((w) => (w.obj as { path?: string }).path)).toEqual([
      join(r.runDir, "pi-agent"),
      join(r.runDir, "pi-ext"),
    ]);
  });

  it("without a run user, the host removes the folders itself", async () => {
    const r = req({ runAs: null });
    const f = await write(r);
    mkdirSync(join(f.home!, ".npm"));
    deletes.length = 0;
    await f.cleanup();
    expect(deletes).toEqual([]);
    expect(existsSync(f.home!)).toBe(false);
  });

  it("a write that fails half way leaves none of the run's folders behind", async () => {
    const r = req({ mcp: MCP });
    // The space's pi folder is a file: its sessions folder cannot be made.
    writeFileSync(join(r.stateDir!, "pi"), "not a folder");
    const err = await write(r).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeTruthy();
    expect(readdirSync(r.runDir)).toEqual([]);
  });
});
