// The host's answer to each call pi's gate sends (`decidePiPermission`), in its fixed order.
// Paths are made up and never read: the rules are lexical.
import { describe, expect, it } from "vitest";

import type { RunPermissionRequest, RunPermissionsService, RunRequest } from "@polvo/kernel";
import { testSpace } from "@polvo/kernel/testing";

import {
  decidePiPermission,
  parseGateCall,
  piPermissionRequest,
  type PiPermissionInput,
} from "../src/permissions.js";

const WORK = "/srv/checkouts/s1/repo";
const RUN = "/srv/runs/r1";
const MEMORY = "/srv/memory/agents/ayan";
const KNOWLEDGE = "/srv/memory/_shared";
const EXTRA = "/srv/checkouts/s1/docs";
const SKILLS = "/srv/state/s1/pi/skills/abc123";
/** pi's HOME: a computer run's, outside the run folder (a run's own is in it, see below). */
const HOME = "/srv/home/agent";

interface Asked extends RunPermissionsService {
  asked: RunPermissionRequest[];
  allowedLog: RunPermissionRequest[];
}

function permissions(
  answer: { allow: boolean; message: string } = { allow: true, message: "" },
): Asked {
  const p: Asked = {
    asked: [],
    allowedLog: [],
    ask(_s, _r, request) {
      p.asked.push(request);
      return Promise.resolve(answer);
    },
    allowed(_s, _r, request) {
      p.allowedLog.push(request);
    },
  };
  return p;
}

const baseReq = (over: Partial<RunRequest> = {}): RunRequest =>
  ({
    runId: "run-1",
    workdir: WORK,
    runDir: RUN,
    memoryDir: MEMORY,
    knowledgeDir: KNOWLEDGE,
    extraDirs: [EXTRA],
    permission: "edit",
    purpose: "turn",
    profile: "standard",
    mcp: null,
    ...over,
  }) as RunRequest;

function input(
  toolName: string,
  args: unknown,
  o: {
    req?: Partial<RunRequest>;
    perms?: Asked | null;
    ready?: boolean;
    skillsDir?: string | null;
    home?: string;
  } = {},
): PiPermissionInput & { perms: Asked | null } {
  const perms = o.perms === undefined ? permissions() : o.perms;
  return {
    call: { toolCallId: "call-1", toolName, input: args },
    req: baseReq(o.req),
    home: o.home ?? HOME,
    skillsDir: o.skillsDir === undefined ? SKILLS : o.skillsDir,
    permissions: perms,
    space: testSpace(),
    ready: () => o.ready ?? true,
    perms,
  };
}

/** The decision, and whether the owner was asked or the allow recorded. */
async function decide(i: ReturnType<typeof input>) {
  const d = await decidePiPermission(i);
  return { d, asked: i.perms?.asked.length ?? 0, recorded: i.perms?.allowedLog.length ?? 0 };
}

describe("decidePiPermission: 1-4, refusals by the run's kind", () => {
  it("1. a run that is not ready or is ending refuses everything, reads too", async () => {
    const r = await decide(input("read", { path: "a.ts" }, { ready: false }));
    expect(r.d).toMatchObject({ allow: false });
    expect(r.asked).toBe(0);
  });

  it("2. a summary run refuses every tool", async () => {
    const r = await decide(input("read", { path: "a.ts" }, { req: { purpose: "summary" } }));
    expect(r.d).toEqual({ allow: false, rule: "summary", message: expect.stringMatching(/summary/) as unknown });
  });

  it("2b. a compact run refuses every tool too", async () => {
    const r = await decide(input("read", { path: "a.ts" }, { req: { purpose: "compact" } }));
    expect(r.d).toEqual({ allow: false, rule: "compact", message: expect.stringMatching(/compact/) as unknown });
  });

  it("3. an untrusted run refuses", async () => {
    const r = await decide(input("read", { path: "a.ts" }, { req: { profile: "untrusted" } }));
    expect(r.d).toMatchObject({ allow: false });
  });

  it.each(["bash", "edit", "write", "powershell", "some_new_tool"])(
    "4. a read run refuses %s without asking",
    async (tool) => {
      const r = await decide(
        input(tool, { path: "a.ts", command: "ls" }, { req: { permission: "read" } }),
      );
      expect(r.d).toEqual({ allow: false, rule: "read_only", message: expect.stringMatching(/read only/) as unknown });
      expect(r.asked).toBe(0);
    },
  );

  it("4. a read run still reads inside its folder", async () => {
    const r = await decide(input("grep", { pattern: "x" }, { req: { permission: "read" } }));
    expect(r.d).toEqual({ allow: true, notice: false });
  });
});

describe("decidePiPermission: 5, control files and polvo's run folder", () => {
  it.each([
    ["read", { path: ".pi/settings.json" }],
    ["read", { path: `${WORK}/sub/.pi` }],
    ["ls", { path: ".claude/" }],
    ["write", { path: ".claude/settings.json", content: "{}" }],
    ["bash", { command: "cat a.ts > .pi/agent/extensions/x.ts" }],
    ["bash", { command: "rm -rf '.claude'" }],
    ["find", { pattern: "*.json", path: ".pi" }],
    ["read", { path: `${RUN}/pi-agent/mcp.json` }],
    ["bash", { command: `cat ${RUN}/pi-ext/gate.mjs` }],
    ["edit", { path: "a.ts", edits: [{ oldText: "x", newText: "y" }], [".pi"]: 1 }],
  ])("refuses %s %j, even with autonomy, without asking", async (tool, args) => {
    const r = await decide(input(tool, args, { req: { autonomy: true } }));
    expect(r.d).toMatchObject({ allow: false });
    expect(r.asked + r.recorded).toBe(0);
  });

  it("a trusted sandbox does not refuse a command for naming a control file", async () => {
    const r = await decide(
      input("bash", { command: "rm -rf '.claude'" }, { req: { autonomy: true, trustedSandbox: true } }),
    );
    expect(r.d).toMatchObject({ allow: true });
  });

  it("an untrusted run stays refused with the trusted flag set", async () => {
    const r = await decide(
      input("bash", { command: "ls" }, { req: { autonomy: true, trustedSandbox: true, profile: "untrusted" } }),
    );
    expect(r.d).toMatchObject({ allow: false });
  });

  it("a change whose text only mentions .pi is not refused for it", async () => {
    const r = await decide(
      input("write", { path: `${MEMORY}/notes.md`, content: "pi keeps .pi in the repo" }),
    );
    expect(r.d).toEqual({ allow: true, notice: false });
  });

  it("an edit's old and new text mentioning .claude/ is not refused for it", async () => {
    const r = await decide(
      input("edit", {
        path: `${MEMORY}/notes.md`,
        edits: [{ oldText: "a", newText: "see .claude/" }],
      }),
    );
    expect(r.d).toEqual({ allow: true, notice: false });
  });

  // #365: a command that only reads, or grep's pattern, may name a control file; a write, move or
  // delete of one, by a tool or a shell command, is refused as before. Names built from parts.
  const PI = `.${"pi"}`;
  const AG = `.${"agents"}`;
  const CL = `.${"claude"}`;

  it.each([
    ["bash", { command: `grep -rn "\\${AG}\\|\\${CL}\\|\\${PI}" /opt/pi/dist` }],
    ["bash", { command: `ls -la ${PI}/agent && cat ${PI}/agent/settings.json | head -20` }],
    ["bash", { command: `find . -name '${PI}' -type d 2>/dev/null`, timeout: 30 }],
  ])("%s %j is asked, not refused", async (tool, args) => {
    const r = await decide(input(tool, args));
    expect(r.d).toEqual({ allow: true, notice: false });
    expect(r.asked).toBe(1);
  });

  it("grep's pattern may name one: inside the run's folders it reads without a card", async () => {
    const r = await decide(input("grep", { pattern: `\\${PI}/skills|${CL}/`, path: "src" }));
    expect(r.d).toEqual({ allow: true, notice: false });
    expect(r.asked + r.recorded).toBe(0);
    const outside = await decide(input("grep", { pattern: `\\${PI}/skills`, path: "/opt/pi/dist" }));
    expect(outside.d).toEqual({ allow: true, notice: false });
    expect(outside.asked).toBe(1);
  });

  it("with autonomy such a command is allowed and recorded", async () => {
    const r = await decide(input("bash", { command: `grep -rn "\\${PI}" src` }, { req: { autonomy: true } }));
    expect(r.d).toEqual({ allow: true, notice: true });
    expect(r.recorded).toBe(1);
  });

  it.each([
    ["bash", { command: `echo '{}' > ${PI}/settings.json` }],
    ["bash", { command: `grep -rn x . >> ${CL}/settings.json` }],
    ["bash", { command: `mv ext.ts ${PI}/extensions/ext.ts` }],
    ["bash", { command: `rm -rf ${PI}` }],
    ["bash", { command: `find ${PI} -delete` }],
    ["bash", { command: `find ${PI} -exec rm {} +` }],
    ["bash", { command: `cat a | tee ${PI}/x` }],
    ["bash", { command: `grep $(rm -rf ${PI}) a` }],
    ["bash", { command: `cat ${RUN}/pi-agent/auth.json` }],
    ["write", { path: `${PI}/settings.json`, content: "{}" }],
    ["write", { path: `${MEMORY}/${PI}/settings.json`, content: "{}" }],
    ["edit", { path: `${CL}/settings.json`, edits: [{ oldText: "a", newText: "b" }] }],
    ["grep", { pattern: "x", path: PI }],
    ["grep", { pattern: "x", glob: `**/${PI}/*` }],
    ["grep", { pattern: `${RUN}/x`, path: "." }],
    ["grep", { pattern: "x", path: ".", nested: { pattern: `${PI}/x` } }],
  ])("%s %j is still refused, even with autonomy", async (tool, args) => {
    const r = await decide(input(tool, args, { req: { autonomy: true } }));
    expect(r.d).toMatchObject({ allow: false });
    expect(r.asked + r.recorded).toBe(0);
  });

  it("the agent's memory notes whose text names control files are written without a card", async () => {
    for (const args of [
      { path: `${MEMORY}/MEMORY.md`, content: `pi reads skills from ${AG}/skills and ${PI}/skills; Claude from ${CL}/` },
      { path: `${MEMORY}/MEMORY.md`, edits: [{ oldText: `see ${PI}/`, newText: `see ${AG}/skills` }] },
    ]) {
      const r = await decide(input(args.content ? "write" : "edit", args, { req: { autonomy: true } }));
      expect(r.d).toEqual({ allow: true, notice: false });
      expect(r.asked + r.recorded).toBe(0);
    }
  });

  it("a name that only contains .pi is no control file", async () => {
    const r = await decide(input("read", { path: "docs/x.pipeline.md" }));
    expect(r.d).toEqual({ allow: true, notice: false });
  });

  it("an input too deep to read whole is refused", async () => {
    let deep: unknown = "x";
    for (let i = 0; i < 40; i++) deep = { a: deep };
    const r = await decide(input("bash", { command: "ls", deep }, { req: { autonomy: true } }));
    expect(r.d).toMatchObject({ allow: false });
    expect(r.asked + r.recorded).toBe(0);
  });

  it("an input with too many values to read whole is refused", async () => {
    const wide = Array.from({ length: 30_000 }, (_, i) => `v${i}`);
    const r = await decide(input("bash", { command: "ls", wide }, { req: { autonomy: true } }));
    expect(r.d).toMatchObject({ allow: false });
  });
});

describe("decidePiPermission: 6, reads inside the run's folders need no card", () => {
  it.each([
    ["read", { path: "src/a.ts" }],
    ["read", { path: `${WORK}/src/a.ts` }],
    ["read", { path: "@src/a.ts" }],
    ["ls", {}],
    ["ls", { path: "." }],
    ["grep", { pattern: "TODO", path: "src", glob: "*.ts" }],
    ["find", { pattern: "**/*.md" }],
    ["read", { path: `${EXTRA}/README.md` }],
    ["read", { path: `${MEMORY}/MEMORY.md` }],
    ["ls", { path: KNOWLEDGE }],
    ["read", { path: `${SKILLS}/review/SKILL.md` }],
  ])("allows %s %j", async (tool, args) => {
    const r = await decide(input(tool, args));
    expect(r.d).toEqual({ allow: true, notice: false });
    expect(r.asked + r.recorded).toBe(0);
  });

  it.each([
    ["read", { path: "../other/a.ts" }],
    ["read", { path: "/etc/passwd" }],
    ["read", { path: "@/etc/passwd" }],
    ["read", { path: "~/.ssh/id_ed25519" }],
    ["read", { path: "~" }],
    ["read", { path: "file:///etc/passwd" }],
    ["ls", { path: "/srv/checkouts/s1" }],
    ["grep", { pattern: "x", glob: "../../**" }],
    ["find", { pattern: "/etc/*" }],
    ["find", { pattern: "../*" }],
    ["read", { path: "a\u0000b" }],
    ["read", {}],
  ])("asks for %s %j: outside, or not a path it can resolve", async (tool, args) => {
    const r = await decide(input(tool, args));
    expect(r.asked).toBe(1);
  });

  // Outside a computer run pi's HOME is the run's own, in polvo's run folder (`PiRunFiles.home`):
  // a `~` path lands there, refused like the same path written out (#450).
  it.each([
    ["read", { path: "~/.ssh/id_ed25519" }],
    ["write", { path: "~/notes.md", content: "x" }],
  ])(
    "refuses %s %j when pi's HOME is in the run folder, even with autonomy",
    async (tool, args) => {
      const r = await decide(
        input(tool, args, { home: `${RUN}/pi-user`, req: { autonomy: true } }),
      );
      expect(r.d).toEqual({
        allow: false,
        message: expect.stringMatching(/run folder/) as unknown,
        rule: "polvo's run folder",
        matchedText: `${args.path} -> ${RUN}/pi-user/${args.path.slice(2)}`,
      });
      expect(r.asked + r.recorded).toBe(0);
      const spelt = await decide(input(tool, { ...args, path: `${RUN}/pi-user/x` }));
      expect(spelt.d).toMatchObject({ allow: false });
    },
  );

  it("a read of the skills folder is asked when the run has none", async () => {
    const r = await decide(
      input("read", { path: `${SKILLS}/review/SKILL.md` }, { skillsDir: null }),
    );
    expect(r.asked).toBe(1);
  });
});

describe("decidePiPermission: 7, changes in the agent's own folders need no card", () => {
  it.each([
    ["write", { path: `${MEMORY}/MEMORY.md`, content: "x" }],
    ["edit", { path: `${KNOWLEDGE}/context/a.md`, edits: [{ oldText: "a", newText: "b" }] }],
    ["edit", { path: `${MEMORY}/a.md`, oldText: "a", newText: "b" }],
  ])("allows %s %j", async (tool, args) => {
    const r = await decide(input(tool, args));
    expect(r.d).toEqual({ allow: true, notice: false });
    expect(r.asked + r.recorded).toBe(0);
  });

  it.each([
    ["write", { path: MEMORY, content: "x" }],
    ["write", { path: `${MEMORY}/../escape.md`, content: "x" }],
    ["write", { path: "src/a.ts", content: "x" }],
    ["write", { path: ".polvo/memory/ayan/MEMORY.md", content: "x" }],
    ["bash", { command: `echo x > ${MEMORY}/a.md` }],
  ])("asks for %s %j", async (tool, args) => {
    const r = await decide(input(tool, args));
    expect(r.asked).toBe(1);
  });

  it("no memory or knowledge folder: never", async () => {
    const r = await decide(
      input(
        "write",
        { path: `${MEMORY}/a.md`, content: "x" },
        { req: { memoryDir: null, knowledgeDir: null } },
      ),
    );
    expect(r.asked).toBe(1);
  });
});

describe("decidePiPermission: 8-9, autonomy or the owner", () => {
  it("8. autonomy allows and records it on the run", async () => {
    const i = input("bash", { command: "npm test" }, { req: { autonomy: true } });
    const r = await decide(i);
    expect(r.d).toEqual({ allow: true, notice: true });
    expect(r.asked).toBe(0);
    expect(i.perms!.allowedLog).toEqual([piPermissionRequest(i.call, WORK)]);
  });

  it("9. otherwise the owner is asked; yes allows", async () => {
    const i = input("bash", { command: "npm test" });
    const r = await decide(i);
    expect(r.d).toEqual({ allow: true, notice: false });
    expect(i.perms!.asked).toEqual([piPermissionRequest(i.call, WORK)]);
    expect(r.recorded).toBe(0);
  });

  it("9. no refuses with the owner's message", async () => {
    const i = input(
      "bash",
      { command: "rm -rf build" },
      { perms: permissions({ allow: false, message: "Not now." }) },
    );
    expect((await decide(i)).d).toEqual({ allow: false, message: "Not now.", by: "owner" });
  });

  it("9. no with an empty message says the owner said no", async () => {
    const i = input(
      "bash",
      { command: "x" },
      { perms: permissions({ allow: false, message: "" }) },
    );
    expect((await decide(i)).d).toEqual({ allow: false, message: "the owner said no", by: "owner" });
  });

  it("no RunPermissions service: refused, with autonomy too", async () => {
    for (const autonomy of [false, true]) {
      const d = await decidePiPermission(
        input("bash", { command: "x" }, { perms: null, req: { autonomy } }),
      );
      expect(d).toMatchObject({
        allow: false,
        message: expect.stringMatching(/cannot ask/) as unknown,
      });
    }
  });

  it("a service that throws refuses, never allows", async () => {
    const i = input("bash", { command: "x" });
    i.permissions = {
      ask: () => Promise.reject(new Error("db down")),
      allowed: () => undefined,
    };
    expect(await decidePiPermission(i)).toMatchObject({ allow: false });
  });

  it("a recorder that throws refuses the autonomy allow", async () => {
    const i = input("bash", { command: "x" }, { req: { autonomy: true } });
    i.permissions = {
      ask: () => Promise.resolve({ allow: true, message: "" }),
      allowed: () => {
        throw new Error("db down");
      },
    };
    expect(await decidePiPermission(i)).toMatchObject({ allow: false });
  });

  it("a polvo tool reaching the host (the gate handles those) is refused", async () => {
    const r = await decide(input("mcp__polvo__wait", {}, { req: { autonomy: true } }));
    expect(r.d).toMatchObject({ allow: false });
    expect(r.asked + r.recorded).toBe(0);
  });
});

describe("piPermissionRequest: the card", () => {
  it("a command: kind execute, the command as input, a one-line title", () => {
    expect(
      piPermissionRequest(
        { toolCallId: "c", toolName: "bash", input: { command: "npm test\necho" } },
        WORK,
      ),
    ).toEqual({
      toolCallId: "c",
      toolName: "bash",
      kind: "execute",
      title: "bash npm test",
      input: { command: "npm test\necho" },
    });
  });

  it("a write: kind edit, its path relative in the title, the new text as the diff", () => {
    expect(
      piPermissionRequest(
        { toolCallId: "c", toolName: "write", input: { path: `${WORK}/a.ts`, content: "x" } },
        WORK,
      ),
    ).toEqual({
      toolCallId: "c",
      toolName: "write",
      kind: "edit",
      title: "write a.ts",
      input: { file_path: `${WORK}/a.ts`, content: "x" },
      diff: { path: `${WORK}/a.ts`, text: "x" },
    });
  });

  it("an edit: kind edit, the path under file_path, edits kept", () => {
    const r = piPermissionRequest(
      {
        toolCallId: "c",
        toolName: "edit",
        input: { path: "a.ts", edits: [{ oldText: "a", newText: "b" }] },
      },
      WORK,
    );
    expect(r).toMatchObject({
      kind: "edit",
      input: { file_path: "a.ts", edits: [{ oldText: "a", newText: "b" }] },
    });
  });

  it.each([
    ["read", "read"],
    ["grep", "search"],
    ["find", "search"],
    ["ls", "search"],
    ["powershell", "execute"],
    ["mystery", "other"],
  ])("%s is kind %s", (tool, kind) => {
    expect(piPermissionRequest({ toolCallId: "c", toolName: tool, input: {} }, WORK).kind).toBe(
      kind,
    );
  });

  it("an input that is not an object is kept under `input`", () => {
    expect(
      piPermissionRequest({ toolCallId: "", toolName: "bash", input: "ls" }, WORK),
    ).toMatchObject({
      toolCallId: null,
      input: { input: "ls" },
    });
  });
});

describe("parseGateCall", () => {
  it("reads the gate's JSON", () => {
    expect(
      parseGateCall(
        JSON.stringify({ toolCallId: "c", toolName: "bash", input: { command: "ls" } }),
      ),
    ).toEqual({
      toolCallId: "c",
      toolName: "bash",
      input: { command: "ls" },
    });
  });

  it.each([
    undefined,
    3,
    "not json",
    "[]",
    JSON.stringify({ toolName: "" }),
    JSON.stringify({ toolCallId: "c" }),
  ])("null for %j", (m) => {
    expect(parseGateCall(m)).toBeNull();
  });
});

describe("decidePiPermission: an error on the way (#501)", () => {
  it("is a fixed refusal for the model; the detail is logged, not sent", async () => {
    const warned: { err: Error }[] = [];
    const p = permissions();
    p.ask = () => Promise.reject(new Error("db password=hunter2 at /srv/secret"));
    const log = { warn: (o: { err: Error }) => warned.push(o) } as never;
    const i = {
      ...input("bash", { command: "npm test" }, { perms: p, req: { autonomy: false } }),
      log,
    };
    const d = await decidePiPermission(i);
    expect(d).toEqual({
      allow: false,
      message: "polvo could not decide on this call, so it was refused",
    });
    expect(warned[0]!.err.message).toContain("hunter2");
  });
});
