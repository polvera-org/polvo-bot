// #450: pi's gate judges a path by where it lands, as the ACP bridge does since #446: each path
// pi's own tools name is resolved by `@polvo/acp`'s `landedIn` (links followed before a `..`, the
// last link too, `~` against pi's HOME), both as the kernel walks it and with `..` folded first
// (as pi's own `resolveToCwd` does), and fails closed. A real folder tree, made here; the names of
// the control folders are built from parts.
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import type { RunPermissionRequest, RunPermissionsService } from "@polvo/kernel";
import { testSpace } from "@polvo/kernel/testing";

import { decidePiPermission, type PiPermissionInput } from "../src/permissions.js";

const CL = `.${"claude"}`;
const PI = `.${"pi"}`;

const root = mkdtempSync(join(tmpdir(), "polvo-pi-450-"));
const work = join(root, "work");
const home = join(root, "home");
const run = join(root, "run");
const memory = join(root, "memory");
afterAll(() => {
  chmodSync(join(work, "shut"), 0o755);
  rmSync(root, { recursive: true, force: true });
});
mkdirSync(join(work, CL, "hooks"), { recursive: true });
mkdirSync(join(work, PI, "agent"), { recursive: true });
mkdirSync(join(work, "docs", "sub"), { recursive: true });
mkdirSync(join(work, "shut"), { mode: 0o755 });
mkdirSync(join(home, CL), { recursive: true });
mkdirSync(run);
mkdirSync(memory);
symlinkSync(join("..", CL), join(work, "docs", "cfg"));
symlinkSync(join(work, PI), join(work, "docs", "agent"));
symlinkSync(join(CL, "settings.json"), join(work, "notes.md"));
symlinkSync("notes.md", join(work, "notes2.md"));
symlinkSync(join(home, CL), join(home, "cfg"));
symlinkSync("loop-b", join(work, "loop-a"));
symlinkSync("loop-a", join(work, "loop-b"));
symlinkSync(join(work, "docs"), join(work, "plain"));
symlinkSync(join("..", CL, "hooks"), join(work, "docs", "hooks"));
symlinkSync(join(CL, "settings.json"), join(work, "shut", "x.md"));
symlinkSync(CL, join(work, "lnk"));
symlinkSync(join(work, "docs", "sub"), join(work, "deep"));
symlinkSync(run, join(work, "run-link"));
symlinkSync(join(work, CL), join(memory, "cfg"));
symlinkSync(CL, join(work, "my cfg"));
// Names pi's `read` reaches by a variant of the name it is given (#454): NFD, a curly quote, a
// narrow no-break space before PM, NFD with a curly quote. Each is reached by one variant only.
symlinkSync(CL, join(work, "cafe\u0301's"));
symlinkSync(CL, join(work, "\u00e9\u2019x"));
symlinkSync(CL, join(work, "shot 3\u202FPM.d"));
symlinkSync(CL, join(work, "shot 4\u202Fpm.d"));
symlinkSync(CL, join(work, "e\u0301\u2019y"));
chmodSync(join(work, "shut"), 0o000);

interface Asked extends RunPermissionsService {
  asked: RunPermissionRequest[];
  allowedLog: RunPermissionRequest[];
}

function permissions(): Asked {
  const p: Asked = {
    asked: [],
    allowedLog: [],
    ask(_s, _r, request) {
      p.asked.push(request);
      return Promise.resolve({ allow: true, message: "" });
    },
    allowed(_s, _r, request) {
      p.allowedLog.push(request);
    },
  };
  return p;
}

/** The decision for one call, with autonomy on, so only a rule refuses it. */
async function decide(toolName: string, args: Record<string, unknown>) {
  const perms = permissions();
  const i: PiPermissionInput = {
    call: { toolCallId: "call-1", toolName, input: args },
    req: {
      runId: "run-1",
      workdir: work,
      home,
      runDir: run,
      memoryDir: memory,
      knowledgeDir: null,
      extraDirs: [],
      permission: "edit",
      purpose: "turn",
      profile: "standard",
      autonomy: true,
    },
    home,
    skillsDir: null,
    permissions: perms,
    space: testSpace(),
    ready: () => true,
  };
  const d = await decidePiPermission(i);
  return { d, asked: perms.asked.length, recorded: perms.allowedLog.length };
}

const write = (path: string, content = "{}") => ["write", { path, content }] as const;

describe("decidePiPermission: a path is judged by where it lands (#450)", () => {
  it("the tree is as the tests expect", () => {
    expect(lstatSync(join(work, "docs", "cfg")).isSymbolicLink()).toBe(true);
  });

  it.each([
    ["a write through a linked folder", write(join(work, "docs", "cfg", "settings.json"))],
    ["a relative write through a linked folder", write("docs/cfg/settings.json")],
    ["a write through a link to pi's control folder", write("docs/agent/settings.json")],
    ["a write to a link that points into it, its file not made yet", write("notes.md")],
    ["a write through a chain of links", write(join(work, "notes2.md"))],
    ["a write by .. through a link", write(`plain/../${CL}/settings.json`)],
    // The link is followed before the `..`, as on open: lexically this is docs/settings.json.
    ["a write by .. after a link into it", write("docs/hooks/../settings.json")],
    ["a write through a link in pi's HOME", write("~/cfg/settings.json")],
    ["a write by .. from a missing folder through a link", write("nope/../lnk/settings.json")],
    [
      "a write by .. from a missing folder inside a folder",
      write("docs/nope/../cfg/settings.json"),
    ],
    ["a write by .. from two missing folders", write("nope/more/../../lnk/settings.json")],
    // The kernel lands in docs/lnk (absent); pi folds `..` first and writes through lnk.
    ["a write by .. after a link elsewhere, folded first", write("deep/../lnk/settings.json")],
    ["a write with pi's @ prefix through a link", write("@docs/cfg/settings.json")],
    ["a write with a no-break space through a link", write("my\u00A0cfg/settings.json")],
    // pi expands only `~` and `~/`: `~x` is a folder under the cwd, so `..` leaves it again.
    ["a write by .. from a ~x folder through a link", write("~x/../docs/cfg/settings.json")],
    [
      "a write as a file: URI through a link",
      write(pathToFileURL(join(work, "lnk", "x.json")).href),
    ],
    // macOS's default file system ignores case: the upper-case spelling is the same folder.
    ["a write to the folder spelt in upper case", write(`${CL.toUpperCase()}/settings.json`)],
    ["a write to pi's folder spelt in upper case", write(`docs/../${PI.toUpperCase()}/x.json`)],
    [
      "an edit through a linked folder",
      [
        "edit",
        { path: "docs/cfg/settings.json", edits: [{ oldText: "a", newText: "b" }] },
      ] as const,
    ],
    ["a read through a linked folder", ["read", { path: "docs/cfg/settings.json" }] as const],
    ["a listing of a linked folder", ["ls", { path: "docs/cfg" }] as const],
    ["a grep under a linked folder", ["grep", { pattern: "x", path: "lnk" }] as const],
    ["a find under a linked folder", ["find", { pattern: "*.json", path: "docs/hooks" }] as const],
    // pi's `read` opens a variant spelling when the given one is missing (#454).
    [
      "a read of a link named in NFD, spelt in NFC",
      ["read", { path: "caf\u00e9's/settings.json" }] as const,
    ],
    [
      "a read of a link named with a curly quote",
      ["read", { path: "\u00e9'x/settings.json" }] as const,
    ],
    [
      "a read of a link named with a narrow space before PM",
      ["read", { path: "shot 3 PM.d/settings.json" }] as const,
    ],
    // pi matches `AM.`/`PM.` in any case (`/ (AM|PM)\./gi`).
    [
      "a read of a link named with a narrow space before a lower-case pm",
      ["read", { path: "shot 4 pm.d/settings.json" }] as const,
    ],
    [
      "a read of a link named in NFD with a curly quote",
      ["read", { path: "\u00e9'y/settings.json" }] as const,
    ],
    // Relative values under other path keys are followed too, for tools pi 1.8.0 does not have.
    [
      "a relative file_path through a linked folder",
      ["ext_tool", { file_path: "docs/cfg/settings.json" }] as const,
    ],
    [
      "a relative filePath through a linked folder",
      ["ext_tool", { filePath: "docs/cfg/settings.json" }] as const,
    ],
    // A link in the agent's memory folder is followed too: rule 7 never sees it.
    ["a write through a link in the memory folder", write(join(memory, "cfg", "settings.json"))],
  ])("%s is refused without asking", async (_name, [tool, args]) => {
    const r = await decide(tool, args);
    expect(r.d).toEqual({
      allow: false,
      message: expect.stringMatching(/which can start programs/) as unknown,
    });
    expect(r.asked + r.recorded).toBe(0);
  });

  it("a write through a link into polvo's run folder is refused", async () => {
    const r = await decide(...write("run-link/x.md"));
    expect(r.d).toEqual({ allow: false, message: expect.stringMatching(/run folder/) as unknown });
    expect(r.asked + r.recorded).toBe(0);
  });

  it("a write through links that loop is refused", async () => {
    const r = await decide(...write("loop-a/x.md"));
    expect(r.d).toEqual({
      allow: false,
      message: expect.stringMatching(/a path polvo cannot follow/) as unknown,
    });
    expect(r.asked + r.recorded).toBe(0);
  });

  // Root reads any folder, so only another user meets the closed one.
  it.skipIf(process.getuid?.() === 0)(
    "a write where polvo cannot follow the folder is refused",
    async () => {
      const r = await decide(...write("shut/x.md"));
      expect(r.d).toEqual({
        allow: false,
        message: expect.stringMatching(/a path polvo cannot follow/) as unknown,
      });
      expect(r.asked + r.recorded).toBe(0);
    },
  );

  it.each([
    [
      "a page whose text names the control folders",
      write("docs/agents.md", `Claude reads ${CL}/settings.json; pi ${PI}/`),
    ],
    ["a write through a link to an ordinary folder", write("plain/agents.md", `see ${CL}/`)],
    ["a write to a file whose name only starts like one", write(`docs/${CL}-notes.md`)],
    ["a write by .. from a missing folder to an ordinary file", write("nope/../docs/agents.md")],
    ["a read through a link to an ordinary folder", ["read", { path: "plain/agents.md" }] as const],
    [
      "a read of a missing file with an apostrophe",
      ["read", { path: "docs/it's new.md" }] as const,
    ],
    // pi's `write` takes the name as given (`resolveToCwd`, no variants): a new folder.
    ["a write spelt in NFC beside a link named in NFD", write("caf\u00e9's/settings.json")],
  ])("%s is allowed", async (_name, [tool, args]) => {
    const r = await decide(tool, args);
    expect(r.d).toMatchObject({ allow: true });
  });

  // A command's words are read by name only, in any case, as in the bridge.
  it("a command naming the folder in upper case is refused", async () => {
    const r = await decide("bash", { command: `echo '{}' > ${CL.toUpperCase()}/settings.json` });
    expect(r.d).toMatchObject({ allow: false });
    expect(r.asked + r.recorded).toBe(0);
  });

  it("a command is read by its words, not followed (as in the bridge)", async () => {
    const r = await decide("bash", { command: "cat docs/agents.md" });
    expect(r.d).toEqual({ allow: true, notice: true });
    expect(r.recorded).toBe(1);
  });
});

// #501: the agent's own folder in the space's HOME is 2770 and the run user's, so the host user may
// not enter it. A path in it is judged as written, not refused for a path polvo cannot follow.
describe("decidePiPermission: the agent's own folder the host may not read (#501)", () => {
  const mine = join(home, "agents", "pena");
  mkdirSync(join(mine, "repo", ".agents"), { recursive: true });
  // Planted by the run user before the folder closed: a link into a checkout's hooks, and one to climb by.
  mkdirSync(join(work, ".git", "hooks"), { recursive: true });
  symlinkSync(join(work, ".git", "hooks"), join(mine, "gl"));
  symlinkSync(work, join(mine, "l"));
  chmodSync(mine, 0o000);
  afterAll(() => chmodSync(mine, 0o755));

  async function ask(toolName: string, args: Record<string, unknown>, autonomy = false) {
    const perms = permissions();
    const i: PiPermissionInput = {
      call: { toolCallId: "call-1", toolName, input: args },
      req: {
        runId: "run-1",
        workdir: work,
        home,
        runDir: run,
        memoryDir: memory,
        knowledgeDir: null,
        extraDirs: [],
        permission: "edit",
        purpose: "turn",
        profile: "standard",
        autonomy,
      },
      home: join(run, "pi-user"),
      skillsDir: null,
      permissions: perms,
      space: testSpace(),
      ready: () => true,
    };
    return { d: await decidePiPermission(i), asked: perms.asked.length };
  }

  it.skipIf(process.getuid?.() === 0)(
    "a write to an absolute path in it is asked, not refused",
    async () => {
      expect(await ask("write", { path: join(mine, "pi-fork-test.txt"), content: "x" })).toEqual({
        d: { allow: true, notice: false },
        asked: 1,
      });
    },
  );

  it.skipIf(process.getuid?.() === 0)("a read in it is allowed without asking", async () => {
    expect(await ask("read", { path: join(mine, "repo", "src", "index.ts") })).toEqual({
      d: { allow: true, notice: false },
      asked: 0,
    });
  });

  it.skipIf(process.getuid?.() === 0)(
    "a write to a control folder in it is still refused",
    async () => {
      const { d, asked } = await ask(
        "write",
        { path: join(mine, "repo", PI, "x.json"), content: "x" },
        true,
      );
      expect(d).toMatchObject({
        allow: false,
        message: expect.stringMatching(/which can start programs/),
      });
      expect(asked).toBe(0);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "a write through a part the host cannot see is refused when nobody is asked, asked otherwise",
    async () => {
      const hook = { path: join(mine, "gl", "pre-commit"), content: "x" };
      const auto = await ask("write", hook, true);
      expect(auto.d).toMatchObject({
        allow: false,
        message: expect.stringMatching(/a path polvo cannot follow/),
      });
      expect(auto.asked).toBe(0);
      expect((await ask("write", hook)).asked).toBe(1);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "a read with a .. after a part the host cannot see is asked",
    async () => {
      expect(await ask("read", { path: `${mine}/l/../../x` })).toEqual({
        d: { allow: true, notice: false },
        asked: 1,
      });
    },
  );

  it("a folder the host may not read outside the run's own is still refused", async () => {
    const { d } = await ask("write", { path: join(work, "shut", "x.md"), content: "x" }, true);
    expect(d).toMatchObject({ allow: false });
  });
});
