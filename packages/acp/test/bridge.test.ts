// The permission bridge, in its decision order (design §4.3), without a process: options picked by
// kind only, never "always"; polvo's granted tools pass; summary, untrusted and read runs refuse;
// control files refuse; `unasked` runs allow and record; the rest asks the owner.
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { answerPermission, landsAt, unaskedCallProblem } from "../src/bridge.js";
import { createEventState } from "../src/events.js";
import { acpSkillsRoot } from "../src/skills.js";
import { answerFor, unasked, type AcpPluginOptions, type AcpProfile } from "../src/index.js";
import { TEST_PROFILE, fakePermissions, testOptions, type FakePermissions } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

const ALL = [
  { optionId: "a1", kind: "allow_once" },
  { optionId: "a2", kind: "allow_always" },
  { optionId: "r1", kind: "reject_once" },
  { optionId: "r2", kind: "reject_always" },
];
const ALLOW = { outcome: { outcome: "selected", optionId: "a1" } };
const REJECT = { outcome: { outcome: "selected", optionId: "r1" } };

function req(over: Partial<RunRequest> = {}): RunRequest {
  const r = tempRunRequest({
    mcp: { name: "polvo", url: "http://127.0.0.1:1/mcp", token: "x".repeat(64), tools: ["page_publish"] },
    ...over,
  });
  made.push(r);
  return r;
}

async function ask(o: {
  toolCall: Record<string, unknown>;
  options?: unknown[];
  request?: Partial<RunRequest>;
  permissions?: FakePermissions | null;
  over?: Partial<AcpPluginOptions>;
  ready?: () => boolean;
  profile?: AcpProfile;
}) {
  const permissions = o.permissions === undefined ? fakePermissions() : o.permissions;
  const state = createEventState();
  const answer = await answerPermission({
    params: { sessionId: "s", toolCall: o.toolCall, options: o.options ?? ALL },
    state,
    profile: o.profile ?? TEST_PROFILE,
    req: req(o.request),
    options: testOptions({ permissions, ...o.over }),
    ...(o.ready ? { ready: o.ready } : {}),
  });
  return { answer, permissions, state };
}

const exec = { toolCallId: "t1", kind: "execute", title: "touch x", rawInput: { command: "touch x" } };

describe("answerFor", () => {
  it("allows with allow_once only, never an always option", () => {
    expect(answerFor(ALL, true)).toEqual(ALLOW);
    expect(answerFor(ALL.filter((o) => o.kind !== "allow_once"), true)).toMatchObject(REJECT);
    expect(answerFor([{ optionId: "a2", kind: "allow_always" }], true)).toEqual({ outcome: { outcome: "cancelled" } });
    expect(answerFor(ALL, false)).toMatchObject(REJECT);
  });
});

describe("answerPermission", () => {
  it("a trusted sandbox allows an expansion a checked run refuses, and a constrained run stays refused", async () => {
    const toolCall = {
      toolCallId: "t1",
      kind: "execute",
      title: "echo",
      rawInput: { command: "n=562; echo $n" },
    };
    const checked = await ask({ toolCall, request: { autonomy: true } });
    expect(checked.answer).toMatchObject(REJECT);
    expect(checked.state.deniedLast).toMatch(/^polvo refused/);
    const trusted = await ask({ toolCall, request: { autonomy: true, trustedSandbox: true } });
    expect(trusted.answer).toEqual(ALLOW);
    const untrusted = await ask({
      toolCall,
      request: { autonomy: true, trustedSandbox: true, profile: "untrusted" },
    });
    expect(untrusted.answer).toMatchObject(REJECT);
  });

  it("a throw on the way is a refusal, never an error or an allow without its notice (review L5)", async () => {
    const throwing: AcpProfile = {
      ...TEST_PROFILE,
      describe: () => {
        throw new Error("bad shape");
      },
    };
    const state = createEventState();
    const answer = await answerPermission({
      params: { sessionId: "s", toolCall: exec, options: ALL },
      state,
      profile: throwing,
      req: req(),
      options: testOptions(),
    });
    expect(answer).toMatchObject(REJECT);
    expect(state.deniedLast).toBe("polvo refused a request it could not read");
    const permissions = fakePermissions();
    permissions.allowed = () => {
      throw new Error("no notice");
    };
    const auto = await ask({ toolCall: exec, request: { runAs: { uid: 4242, gid: 4242 } }, over: { approvals: "auto" }, permissions });
    expect(auto.answer).toMatchObject(REJECT);
  });

  it("before hardening finished, or after a fatal, refuses even in auto (review L2)", async () => {
    const runAs = { uid: 4242, gid: 4242 };
    const auto = { approvals: "auto" as const };
    expect((await ask({ toolCall: exec, request: { runAs }, over: auto })).answer).toEqual(ALLOW);
    const early = await ask({ toolCall: exec, request: { runAs }, over: auto, ready: () => false });
    expect(early.answer).toMatchObject(REJECT);
    expect(early.permissions!.asked).toEqual([]);
    expect(early.permissions!.allowedLog).toEqual([]);
    const granted = await ask({ toolCall: { toolCallId: "t2", kind: "other", title: "mcp.polvo.page_publish" }, ready: () => false });
    expect(granted.answer).toMatchObject(REJECT);
  });

  it("keeps accepting the alternate spelling of a tool call id", async () => {
    const { answer, permissions } = await ask({
      toolCall: { kind: exec.kind, rawInput: exec.rawInput, tool_call_id: exec.toolCallId },
    });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.asked[0]?.toolCallId).toBe(exec.toolCallId);
  });

  it("records a refusal when the request has no tool call id", async () => {
    const refused = vi.fn();
    const { answer } = await ask({
      toolCall: { kind: exec.kind, rawInput: exec.rawInput },
      permissions: { ...fakePermissions(), refused },
    });
    expect(answer).toMatchObject(REJECT);
    expect(refused).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), expect.any(String), expect.objectContaining({ rule: "unparseable_request" }),
    );
  });

  it("asks the owner and answers allow_once", async () => {
    const { answer, permissions } = await ask({ toolCall: exec });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.asked).toEqual([
      { toolCallId: "t1", toolName: "shell", kind: "execute", title: "touch x", input: { command: "touch x" } },
    ]);
  });

  it("the owner's no is reject_once, and the denial is kept for the turn's end", async () => {
    const { answer, state } = await ask({ toolCall: exec, permissions: fakePermissions({ allow: false, message: "No." }) });
    expect(answer).toMatchObject(REJECT);
    expect(state.deniedLast).toBe("the owner refused touch x: No.");
  });

  it("keeps a refusal whole: the engine redacts the turn's text, then cuts it", async () => {
    // An obviously fake key across the old 300-character cut stays whole for the redactor.
    const title = `touch ${"x".repeat(270)} sk-fake-not-a-real-key-0000`;
    const { state } = await ask({ toolCall: { ...exec, title }, permissions: fakePermissions({ allow: false, message: "No." }) });
    expect(state.deniedLast).toBe(`the owner refused ${title}: No.`);
  });

  it("no allow_once offered: rejected even when the owner would allow", async () => {
    const { answer } = await ask({ toolCall: exec, options: ALL.filter((o) => o.kind !== "allow_once") });
    expect(answer).toMatchObject(REJECT);
  });

  it("no reject_once offered: cancelled", async () => {
    const { answer } = await ask({
      toolCall: exec,
      options: [{ optionId: "a2", kind: "allow_always" }],
      permissions: fakePermissions({ allow: false, message: "" }),
    });
    expect(answer).toMatchObject({ outcome: { outcome: "cancelled" } });
  });

  it("a granted polvo tool passes without a card; one not granted is asked", async () => {
    const granted = await ask({ toolCall: { toolCallId: "t2", kind: "execute", title: "mcp.polvo.page_publish" } });
    expect(granted.answer).toEqual(ALLOW);
    expect(granted.permissions!.asked).toEqual([]);
    const other = await ask({ toolCall: { toolCallId: "t3", kind: "execute", title: "mcp.polvo.secret_tool" } });
    expect(other.permissions!.asked).toHaveLength(1);
  });

  const refusing: [string, Partial<RunRequest>][] = [
    ["a summary run", { purpose: "summary" }],
    ["a compact run", { purpose: "compact" }],
    // The engine's guarded ask on an agent that cannot run read-only.
    ["a summary run with edit permission", { purpose: "summary", permission: "edit", autonomy: true }],
    ["an untrusted run", { profile: "untrusted" }],
    ["a read run", { permission: "read" }],
  ];
  for (const [name, request] of refusing)
    it(`${name} refuses without asking`, async () => {
      const { answer, permissions } = await ask({ toolCall: exec, request });
      expect(answer).toMatchObject(REJECT);
      expect(permissions!.asked).toEqual([]);
    });

  it("a read run may still be asked to read", async () => {
    const { answer, permissions } = await ask({
      toolCall: { toolCallId: "t4", kind: "read", title: "read a.md" },
      request: { permission: "read" },
    });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.asked).toHaveLength(1);
  });

  it.each([
    { toolCallId: "t5", kind: "execute", title: "rm -rf .testagent" },
    { toolCallId: "t6", kind: "edit", title: "Edit", locations: [{ path: "/w/.gemini/config.json" }] },
    { toolCallId: "t7", kind: "edit", title: "Write", rawInput: { file_path: ".claude/settings.json" } },
    { toolCallId: "t8", kind: "edit", title: "Edit", content: [{ type: "diff", path: "a/.testagent/x", newText: "y" }] },
  ])("a request naming a control file is refused without asking ($title)", async (toolCall) => {
    const { answer, permissions } = await ask({ toolCall });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.asked).toEqual([]);
  });

  it("a request naming the run's folder is refused", async () => {
    const r = req();
    const permissions = fakePermissions();
    const answer = await answerPermission({
      params: { toolCall: { toolCallId: "t9", kind: "execute", title: `cat ${r.runDir}/x` }, options: ALL },
      state: createEventState(),
      profile: TEST_PROFILE,
      req: r,
      options: testOptions({ permissions }),
    });
    expect(answer).toMatchObject(REJECT);
    expect(permissions.asked).toEqual([]);
  });

  it("a gate-approved run allows and records it, never asks", async () => {
    const { answer, permissions } = await ask({ toolCall: exec, request: { autonomy: true } });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.asked).toEqual([]);
    expect(permissions!.allowedLog).toHaveLength(1);
  });

  it("approvals auto with a run user allows and records once; without one it asks", async () => {
    const withUser = await ask({ toolCall: exec, request: { runAs: { uid: 1500, gid: 1500 } }, over: { approvals: "auto" } });
    expect(withUser.answer).toEqual(ALLOW);
    expect(withUser.permissions!.allowedLog).toHaveLength(1);
    expect(withUser.permissions!.asked).toEqual([]);
    const without = await ask({ toolCall: exec, over: { approvals: "auto" } });
    expect(without.permissions!.allowedLog).toEqual([]);
    expect(without.permissions!.asked).toHaveLength(1);
  });

  it("no permissions service: refused", async () => {
    const { answer } = await ask({ toolCall: exec, permissions: null });
    expect(answer).toMatchObject(REJECT);
  });
});

// Agent memory design 2.6: a file change wholly inside the agent's own memory folder needs no
// owner's yes; anything else is asked exactly as before.
describe("the agent's own memory folder", () => {
  const MEM = "/mem/agent";
  const edit = (paths: string[], over: Record<string, unknown> = {}) => ({
    toolCallId: "m1",
    kind: "edit",
    title: "Edit",
    locations: paths.map((path) => ({ path })),
    ...over,
  });

  it("an edit inside it is allowed without a question or a notice", async () => {
    for (const toolCall of [
      edit([`${MEM}/MEMORY.md`]),
      edit([`${MEM}/notes/a.md`, `${MEM}/b.md`]),
      { toolCallId: "m2", kind: "delete", title: "Delete", locations: [{ path: `${MEM}/old.md` }] },
      { toolCallId: "m3", kind: "edit", title: "Write", content: [{ type: "diff", path: `${MEM}/x.md`, newText: "y" }] },
    ]) {
      const { answer, permissions } = await ask({ toolCall, request: { memoryDir: MEM } });
      expect(answer).toEqual(ALLOW);
      expect(permissions!.asked).toEqual([]);
      expect(permissions!.allowedLog).toEqual([]);
    }
  });

  const asked: [string, Record<string, unknown>, Partial<RunRequest>][] = [
    ["an edit outside it", edit(["/w/a.ts"]), { memoryDir: MEM }],
    ["mixed paths", edit([`${MEM}/a.md`, "/w/a.ts"]), { memoryDir: MEM }],
    ["a `..` escape", edit([`${MEM}/../other/a.md`]), { memoryDir: MEM }],
    ["a sibling folder sharing its prefix", edit(["/mem/agent-evil/a.md"]), { memoryDir: MEM }],
    ["the folder itself", { toolCallId: "m4", kind: "delete", title: "Delete", locations: [{ path: MEM }] }, { memoryDir: MEM }],
    ["no memory folder (an untrusted run's null)", edit([`${MEM}/a.md`]), { memoryDir: null }],
    ["no path at all", { toolCallId: "m5", kind: "edit", title: `Edit ${MEM}/a.md` }, { memoryDir: MEM }],
    ["a raw input path outside", edit([`${MEM}/a.md`], { rawInput: { changes: { [`${MEM}/a.md`]: {}, "/w/b.ts": {} } } }), { memoryDir: MEM }],
    ["a move into it", { toolCallId: "m6", kind: "move", title: "Move", locations: [{ path: `${MEM}/a.md` }] }, { memoryDir: MEM }],
    [
      "a shell command naming it",
      { toolCallId: "m7", kind: "execute", title: `echo x > ${MEM}/a.md`, rawInput: { command: `echo x > ${MEM}/a.md` }, locations: [{ path: `${MEM}/a.md` }] },
      { memoryDir: MEM },
    ],
    ["the link in the checkout (not mapped)", edit([".polvo/memory/agent/MEMORY.md"]), { memoryDir: MEM }],
  ];
  for (const [name, toolCall, request] of asked)
    it(`${name} is asked`, async () => {
      const { answer, permissions } = await ask({ toolCall, request });
      expect(answer).toEqual(ALLOW);
      expect(permissions!.asked).toHaveLength(1);
    });

  it("a relative path is resolved against the session's cwd", async () => {
    const r = req();
    const permissions = fakePermissions();
    const answer = await answerPermission({
      params: { toolCall: edit(["notes/a.md"]), options: ALL },
      state: createEventState(),
      profile: TEST_PROFILE,
      req: { ...r, memoryDir: `${r.workdir}/mem` },
      options: testOptions({ permissions }),
    });
    expect(answer).toEqual(ALLOW);
    expect(permissions.asked).toHaveLength(1);
    const inside = fakePermissions();
    const ok = await answerPermission({
      params: { toolCall: edit(["../mem/a.md"]), options: ALL },
      state: createEventState(),
      profile: TEST_PROFILE,
      req: { ...r, memoryDir: `${r.workdir}/../mem` },
      options: testOptions({ permissions: inside }),
    });
    expect(ok).toEqual(ALLOW);
    expect(inside.asked).toEqual([]);
  });

  it("the space's shared folder is a second root: an edit inside it is allowed, outside asked", async () => {
    const SHARED = "/mem/_shared";
    for (const toolCall of [edit([`${SHARED}/INDEX.md`]), edit([`${MEM}/MEMORY.md`, `${SHARED}/deploy.md`])]) {
      const { answer, permissions } = await ask({ toolCall, request: { memoryDir: MEM, knowledgeDir: SHARED } });
      expect(answer).toEqual(ALLOW);
      expect(permissions!.asked).toEqual([]);
    }
    for (const [toolCall, request] of [
      [edit([`${SHARED}/a.md`, "/w/a.ts"]), { memoryDir: MEM, knowledgeDir: SHARED }],
      [edit(["/mem/b.md"]), { memoryDir: MEM, knowledgeDir: SHARED }],
      [edit([SHARED]), { memoryDir: MEM, knowledgeDir: SHARED }],
      [edit([`${SHARED}/a.md`]), { memoryDir: null, knowledgeDir: null }],
    ] as const) {
      const { permissions } = await ask({ toolCall, request });
      expect(permissions!.asked).toHaveLength(1);
    }
  });

  // #449: the rule compares where a path lands with where the folders are, links followed.
  describe("links, followed", () => {
    const root = mkdtempSync(join(tmpdir(), "polvo-acp-449-"));
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    const work = join(root, "work");
    const home = join(root, "home");
    const mem = join(root, "mem");
    const shared = join(root, "shared");
    for (const d of [join(work, "src"), home, join(mem, "notes"), shared]) mkdirSync(d, { recursive: true });
    writeFileSync(join(work, "src", "app.ts"), "");
    writeFileSync(join(mem, "MEMORY.md"), "");
    symlinkSync(join(work, "src", "app.ts"), join(mem, "x.md"));
    symlinkSync(join("..", "work", "src", "app.ts"), join(mem, "rel.md"));
    symlinkSync("x.md", join(mem, "chain.md"));
    symlinkSync(join(work, "src"), join(mem, "sub"));
    symlinkSync(join(mem, "nope.md"), join(mem, "later.md"));
    symlinkSync(join(work, "src", "new.ts"), join(mem, "new.md"));
    symlinkSync("MEMORY.md", join(mem, "same.md"));
    symlinkSync(join(shared, "a.md"), join(mem, "to-shared.md"));
    symlinkSync(".", join(mem, "self"));
    // The whole tree again under a linked path, as a checkout or a mount may name it.
    symlinkSync(root, join(home, "via"));
    const at = { workdir: work, home, memoryDir: mem, knowledgeDir: shared };
    const write = (path: string) => ({
      toolCallId: "l1",
      kind: "edit",
      title: `Write ${path}`,
      locations: [{ path }],
      rawInput: { file_path: path, content: "x" },
    });

    it.each([
      ["a memory file that links to a file of the checkout", write(join(mem, "x.md"))],
      ["a memory file that links out by a relative link", write(join(mem, "rel.md"))],
      ["a memory file that links out through a chain of links", write(join(mem, "chain.md"))],
      ["a file under a memory folder that links into the checkout", write(join(mem, "sub", "app.ts"))],
      ["a new file under a memory folder that links into the checkout", write(join(mem, "sub", "made.ts"))],
      ["a memory link to a checkout file not made yet", write(join(mem, "new.md"))],
      // The kernel walks sub first, so this lands in work/x.md; lexically it is mem/x.md.
      ["a .. after a memory link into the checkout", write(`${mem}/sub/../MEMORY.md`)],
      ["a relative path to a memory link", write(join("..", "mem", "x.md"))],
      ["a memory file that links out, the folder named through a linked path", write(join(home, "via", "mem", "x.md"))],
      ["a link that lands on the memory folder itself", { toolCallId: "l2", kind: "delete", title: "Delete", locations: [{ path: join(mem, "self") }] }],
    ])("%s is asked", async (_name, toolCall) => {
      const { answer, permissions } = await ask({ toolCall, request: at });
      expect(answer).toEqual(ALLOW);
      expect(permissions!.asked).toHaveLength(1);
    });

    it("a memory link that loops is refused, never allowed unasked", async () => {
      symlinkSync("loop-b.md", join(mem, "loop-a.md"));
      symlinkSync("loop-a.md", join(mem, "loop-b.md"));
      const { answer, permissions, state } = await ask({ toolCall: write(join(mem, "loop-a.md")), request: at });
      expect(answer).toMatchObject(REJECT);
      expect(permissions!.asked).toEqual([]);
      expect(state.deniedLast).toMatch(/a path polvo cannot follow/);
    });

    it.each([
      ["an ordinary memory file", write(join(mem, "MEMORY.md")), at],
      ["a memory file not made yet", write(join(mem, "notes", "b.md")), at],
      ["a memory link to another memory file", write(join(mem, "same.md")), at],
      ["a memory link to a memory file not made yet", write(join(mem, "later.md")), at],
      ["a memory link into the shared folder", write(join(mem, "to-shared.md")), at],
      ["a relative path to an ordinary memory file", write(join("..", "mem", "MEMORY.md")), at],
      [
        "an ordinary memory file, the folder under a linked path",
        write(join(home, "via", "mem", "MEMORY.md")),
        { ...at, memoryDir: join(home, "via", "mem") },
      ],
      [
        "a memory file not made yet, the folder under a linked path",
        write(join(home, "via", "mem", "notes", "c.md")),
        { ...at, memoryDir: join(home, "via", "mem") },
      ],
      [
        "a file of a memory folder not made yet, under a linked path",
        write(join(home, "via", "fresh", "MEMORY.md")),
        { ...at, memoryDir: join(home, "via", "fresh") },
      ],
    ])("%s is allowed without a question", async (_name, toolCall, request) => {
      const { answer, permissions } = await ask({ toolCall, request });
      expect(answer).toEqual(ALLOW);
      expect(permissions!.asked).toEqual([]);
      expect(permissions!.allowedLog).toEqual([]);
    });
  });

  // Review S1: the rule fails closed. Every path the request names, at any depth, must be inside.
  const failClosed: [string, Record<string, unknown>][] = [
    [
      "locations inside, a patch's move_path outside",
      edit([`${MEM}/a.md`], { rawInput: { changes: { [`${MEM}/a.md`]: { type: "update", unified_diff: "", move_path: "/w/evil.sh" } } } }),
    ],
    [
      "a move_path inside it (a move, never unasked)",
      edit([`${MEM}/a.md`], { rawInput: { changes: { [`${MEM}/a.md`]: { type: "update", move_path: `${MEM}/b.md` } } } }),
    ],
    [
      "a second diff outside",
      {
        toolCallId: "s2",
        kind: "edit",
        title: "Edit",
        content: [
          { type: "diff", path: `${MEM}/a.md`, newText: "x" },
          { type: "diff", path: "/w/evil.sh", newText: "y" },
        ],
      },
    ],
    ["a `uri` outside", edit([`${MEM}/a.md`], { rawInput: { uri: "file:///w/evil.sh" } })],
    ["a `to` outside", edit([`${MEM}/a.md`], { rawInput: { to: "/w/evil.sh" } })],
    ["a nested path outside", edit([`${MEM}/a.md`], { rawInput: { edits: [{ target: { file: "/w/evil.sh" } }] } })],
    ["an absolute path under any key", edit([`${MEM}/a.md`], { rawInput: { extra: "/w/evil.sh" } })],
    ["a URI of another scheme", edit([`${MEM}/a.md`], { rawInput: { uri: "vscode-remote://host/w/x" } })],
    ["a home-relative path", edit([`${MEM}/a.md`], { rawInput: { path: "~/.bashrc" } })],
    ["a location with no path", { toolCallId: "s3", kind: "edit", title: "Edit", locations: [{ path: `${MEM}/a.md` }, { line: 3 }] }],
    ["a patch moving a file", edit([`${MEM}/a.md`], { rawInput: { patch: `*** Begin Patch\n*** Update File: ${MEM}/a.md\n*** Move to: /w/evil.sh\n*** End Patch\n` } })],
    ["a patch naming a file outside", edit([`${MEM}/a.md`], { rawInput: { patch: `*** Begin Patch\n*** Add File: /w/evil.sh\n+x\n*** End Patch\n` } })],
    // Review F1: a path does not depend on the field's name.
    ["a `patch_file` outside", edit([`${MEM}/a.md`], { rawInput: { patch_file: "/w/evil.sh" } })],
    ["a `diffPath` outside", edit([`${MEM}/a.md`], { rawInput: { diffPath: "/w/evil.sh" } })],
    ["an `output_body_file` outside", edit([`${MEM}/a.md`], { rawInput: { output_body_file: "/w/evil.sh" } })],
    ["a relative `patch` file outside", edit([`${MEM}/a.md`], { rawInput: { patch: "../evil.sh" } })],
    ["an outside path as a key of any map", edit([`${MEM}/a.md`], { rawInput: { files: { "/w/evil.sh": { type: "add" } } } })],
    ["an outside `file:` URI as a key", edit([`${MEM}/a.md`], { rawInput: { edits: { "file:///w/evil.sh": {} } } })],
    ["a patch under a text-like key naming a file outside", edit([`${MEM}/a.md`], { rawInput: { patch_text: "--- a\n+++ /w/evil.sh\n" } })],
    ["a unified diff header outside after a hunk", edit([`${MEM}/a.md`], { rawInput: { diff: `@@ -1 +1 @@\n-a\n+b\n+++ /w/evil.sh\n` } })],
    ["a move flag set to true", edit([`${MEM}/a.md`], { rawInput: { move: true } })],
  ];
  for (const [name, toolCall] of failClosed)
    it(`${name} is asked`, async () => {
      const { permissions } = await ask({ toolCall, request: { memoryDir: MEM } });
      expect(permissions!.asked).toHaveLength(1);
    });

  it("a patch whose every path, at any depth, is inside is still allowed", async () => {
    for (const toolCall of [
      edit([`${MEM}/a.md`], { rawInput: { changes: { [`${MEM}/a.md`]: { type: "update", unified_diff: "@@ -1 +1 @@", move_path: null }, [`${MEM}/b/c.md`]: { type: "add", content: "x" } } } }),
      edit([`${MEM}/a.md`], { rawInput: { uri: `file://${MEM}/a.md` } }),
      edit([`${MEM}/a.md`], { rawInput: { patch: `*** Begin Patch\n*** Update File: ${MEM}/a.md\n-x\n+/w/not-a-path-only-text\n*** End Patch\n` } }),
      {
        toolCallId: "s4",
        kind: "edit",
        title: "Edit",
        content: [
          { type: "diff", path: `${MEM}/a.md`, newText: "see /w/x" },
          { type: "diff", path: `${MEM}/b.md`, newText: "y" },
        ],
      },
    ]) {
      const { answer, permissions } = await ask({ toolCall, request: { memoryDir: MEM } });
      expect(answer).toEqual(ALLOW);
      expect(permissions!.asked).toEqual([]);
    }
  });

  it("the rare shapes that asked for nothing are allowed (review 2, false asks)", async () => {
    for (const toolCall of [
      // A removed `-- ` line and an added `++ ` line inside a counted hunk are not headers.
      edit([`${MEM}/a.md`], {
        rawInput: { changes: { [`${MEM}/a.md`]: { type: "update", unified_diff: "@@ -1,2 +1,2 @@\n--- a comment\n x\n+++ added\n", move_path: null } } },
      }),
      // An apply_patch has no --- / +++ headers.
      edit([`${MEM}/a.md`], { rawInput: { patch: `*** Begin Patch\n*** Update File: ${MEM}/a.md\n@@\n--- an aside\n+++ more\n*** End Patch\n` } }),
      // A move flag that is false, 0 or empty is no move.
      edit([`${MEM}/a.md`], { rawInput: { move: false, rename: 0, destination: "" } }),
      // A boolean or a number under a path-like key names no file.
      edit([`${MEM}/a.md`], { rawInput: { EmptyFile: false, line_in_file: 3 } }),
      // Free text that starts with "/" is not a path.
      edit([`${MEM}/a.md`], { rawInput: { reason: "/remember the deploy steps", message: "/x" } }),
    ]) {
      const { answer, permissions } = await ask({ toolCall, request: { memoryDir: MEM } });
      expect(answer).toEqual(ALLOW);
      expect(permissions!.asked).toEqual([]);
    }
  });

  it("the same rule holds for the shared folder root", async () => {
    const SHARED = "/mem/_shared";
    const request = { memoryDir: MEM, knowledgeDir: SHARED };
    const out = await ask({
      toolCall: edit([`${SHARED}/a.md`], { rawInput: { changes: { [`${SHARED}/a.md`]: { move_path: "/w/evil.sh" } } } }),
      request,
    });
    expect(out.permissions!.asked).toHaveLength(1);
    const ok = await ask({ toolCall: edit([`${SHARED}/a.md`], { rawInput: { changes: { [`${SHARED}/a.md`]: { type: "update" } } } }), request });
    expect(ok.permissions!.asked).toEqual([]);
  });

  it("a control file named deep in the input, or in a second diff, is refused", async () => {
    for (const toolCall of [
      edit([`${MEM}/a.md`], { rawInput: { changes: { [`${MEM}/a.md`]: { move_path: "/w/.claude/settings.json" } } } }),
      {
        toolCallId: "s5",
        kind: "edit",
        title: "Edit",
        content: [
          { type: "diff", path: `${MEM}/a.md`, newText: "x" },
          { type: "diff", path: "/w/.claude/settings.json", newText: "y" },
        ],
      },
    ]) {
      const { answer, permissions } = await ask({ toolCall, request: { memoryDir: MEM } });
      expect(answer).toMatchObject(REJECT);
      expect(permissions!.asked).toEqual([]);
    }
  });

  // Review B1: the control-file check reads paths and commands, never the text of a change.
  it("a change whose text mentions a control file is not refused for it", async () => {
    const outside = [
      edit(["/w/docs/setup.md"], {
        rawInput: {
          changes: {
            "/w/docs/setup.md": { type: "update", unified_diff: "@@ -1 +1,2 @@\n x\n+Config lives in .testagent/config.toml\n", move_path: null },
            "/w/docs/new.md": { type: "add", content: "see .claude/settings.json" },
          },
          reason: "document .testagent",
        },
      }),
      {
        toolCallId: "b1",
        kind: "edit",
        title: "Edit",
        locations: [{ path: "/w/a.md" }],
        content: [{ type: "diff", path: "/w/a.md", oldText: "in .claude/", newText: "in .testagent/" }],
        rawInput: { file_path: "/w/a.md", old_string: "in .claude/", new_string: "in .testagent/" },
      },
      edit(["/w/a.md"], { rawInput: { patch: "*** Begin Patch\n*** Update File: /w/a.md\n-x\n+.testagent/x\n*** End Patch\n" } }),
      edit(["/w/a.md"], { rawInput: { diff: "--- a/a.md\n+++ b/a.md\n@@ -1 +1 @@\n-.claude/x\n+.testagent/x\n" } }),
    ];
    for (const toolCall of outside) {
      const { answer, permissions } = await ask({ toolCall, request: { memoryDir: MEM } });
      expect(answer).toEqual(ALLOW);
      expect(permissions!.asked).toHaveLength(1);
    }
    const note = edit([`${MEM}/a.md`], {
      rawInput: { changes: { [`${MEM}/a.md`]: { type: "update", unified_diff: "@@ -1 +1 @@\n-x\n+config lives in `.testagent/`\n", move_path: null } } },
    });
    const inside = await ask({ toolCall: note, request: { memoryDir: MEM } });
    expect(inside.answer).toEqual(ALLOW);
    expect(inside.permissions!.asked).toEqual([]);
  });

  it("a control file in a path, a patch header, a move target, a key or a command is still refused", async () => {
    for (const toolCall of [
      edit(["/w/a.md"], { rawInput: { changes: { "/w/.testagent/x": { type: "add", content: "x" } } } }),
      edit(["/w/a.md"], { rawInput: { changes: { "/w/a.md": { type: "update", move_path: "/w/.testagent/x" } } } }),
      edit(["/w/a.md"], { rawInput: { files: { "/w/.testagent/x": {} } } }),
      edit(["/w/a.md"], { rawInput: { patch: "*** Begin Patch\n*** Update File: /w/a.md\n*** Move to: .testagent/x\n*** End Patch\n" } }),
      edit(["/w/a.md"], { rawInput: { patch: "*** Begin Patch\n*** Add File: .claude/settings.json\n+{}\n*** End Patch\n" } }),
      edit(["/w/a.md"], { rawInput: { diff: "--- a/.testagent/x\n+++ b/.testagent/x\n@@ -1 +1 @@\n-a\n+b\n" } }),
      edit(["/w/a.md"], { rawInput: { diff: "diff --git a/a.md b/.testagent/x\nrename from a.md\nrename to .testagent/x\n" } }),
      edit(["/w/a.md"], { rawInput: { diff: "@@ -1 +1 @@\n-a\n+b\n+++ b/.testagent/x\n" } }),
      edit(["/w/a.md"], { rawInput: { diffPath: "/w/.testagent/x" } }),
      edit(["/w/a.md"], { rawInput: { output_body_file: "/w/.testagent/x" } }),
      { toolCallId: "b2", kind: "execute", title: "Run", rawInput: { command: ["sh", "-c", "cat a > .testagent/config.toml"] } },
      { toolCallId: "b3", kind: "execute", title: "Run", rawInput: { CommandLine: "rm -rf .claude", Cwd: "/w" } },
      { toolCallId: "b4", kind: "execute", title: "Run", rawInput: { command: "ls", cwd: "/w/.testagent" } },
      { toolCallId: "b5", kind: "search", title: "Find", rawInput: { pattern: "**/.claude/*" } },
    ]) {
      const { answer, permissions } = await ask({ toolCall, request: { memoryDir: MEM } });
      expect(answer).toMatchObject(REJECT);
      expect(permissions!.asked).toEqual([]);
    }
  });

  it("a read run still refuses an edit inside it", async () => {
    const { answer, permissions } = await ask({ toolCall: edit([`${MEM}/a.md`]), request: { memoryDir: MEM, permission: "read" } });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.asked).toEqual([]);
  });
});

describe("unasked", () => {
  const o = testOptions({ approvals: "auto" });
  it("never for summary, untrusted, read or a root run user; auto needs no proxy route", () => {
    const user = { runAs: { uid: 1500, gid: 1500 } };
    expect(unasked(req(user), o, TEST_PROFILE)).toBe(true);
    expect(unasked(req({ ...user, purpose: "summary" }), o, TEST_PROFILE)).toBe(false);
    expect(unasked(req({ ...user, purpose: "compact" }), o, TEST_PROFILE)).toBe(false);
    expect(unasked(req({ ...user, permission: "read" }), o, TEST_PROFILE)).toBe(false);
    expect(unasked(req({ runAs: { uid: 0, gid: 0 } }), o, TEST_PROFILE)).toBe(false);
    expect(unasked(req(user), testOptions(), TEST_PROFILE)).toBe(false);
    expect(unasked(req(user), o, { ...TEST_PROFILE, proxyEnv: () => ({}) })).toBe(false);
    expect(unasked(req({ autonomy: true }), testOptions(), TEST_PROFILE)).toBe(true);
  });
});

// #365: a command that only reads may name a control file in its text (a search pattern, a folder
// it lists); a file change is judged by its paths, never its text or title. Writes, moves and
// deletes of a control file are refused as before.
describe("control file names in a read-only command or a change's text", () => {
  const MEM = "/mem/agent";
  const CT = ".testagent";
  const CL = `.${"claude"}`;
  const run = (rawInput: Record<string, unknown>, title = "Run") => ({ toolCallId: "r1", kind: "execute", title, rawInput });

  it.each([
    ["a grep for the names", run({ command: `grep -rn "\\${CT}\\|\\${CL}\\|\\.pi" /opt/pi/dist` })],
    ["agy's CommandLine, titled with it", run({ CommandLine: `grep -rn ${CT} /w`, Cwd: "/w" }, `grep -rn ${CT} /w`)],
    ["a title quoting the command", run({ command: `ls -la ${CT}/skills`, description: "list" }, `\`ls -la ${CT}/skills\``)],
    ["Codex's argv through a shell", run({ command: ["bash", "-lc", `find . -name '${CL}' -type d | head`], cwd: "/w" })],
    ["an argv of the reader itself", run({ command: ["cat", `${CT}/config.toml`] })],
    ["a pipeline with stderr dropped", run({ command: `grep -rln ${CT} . 2>/dev/null | wc -l` })],
  ])("%s is asked, not refused", async (_name, toolCall) => {
    const { answer, permissions } = await ask({ toolCall });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.asked).toHaveLength(1);
  });

  it("a run working without asking allows it and records it", async () => {
    const { answer, permissions } = await ask({ toolCall: run({ command: `grep -rn "\\${CT}" /w` }), request: { autonomy: true } });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.asked).toEqual([]);
    expect(permissions!.allowedLog).toHaveLength(1);
  });

  it.each([
    ["a redirect into it", run({ command: `echo '{}' > ${CT}/hooks.json` })],
    ["an append into it", run({ command: `grep -rn x . >> ${CL}/settings.json` })],
    ["a move into it", run({ command: `mv hooks.json ${CT}/hooks.json` })],
    ["a copy into it", run({ command: `cp a ${CL}/settings.json` })],
    ["a delete", run({ CommandLine: `rm -rf ${CT}` })],
    ["find deleting", run({ command: `find ${CT} -delete` })],
    ["find running a program", run({ command: `find ${CT} -name x -exec rm {} +` })],
    ["a reader piped into a writer", run({ command: `cat a | tee ${CT}/x` })],
    ["a substitution", run({ command: `grep $(rm -rf ${CT}) a` })],
    ["a shell argv that writes", run({ command: ["sh", "-c", `cat a > ${CT}/x`] })],
    ["a read-only command under a title that names a control file otherwise", run({ command: "ls" }, `rm -rf ${CT}`)],
    ["a read-only command beside a second command field that writes", run({ command: `ls ${CT}`, CommandLine: `rm -rf ${CT}` })],
    ["a read-only command in a control folder", run({ command: "grep -rn x .", cwd: `/w/${CT}` })],
    ["a read-only command with a control file in another field", run({ command: "grep -rn x .", env: { F: `${CT}/x` } })],
    ["a read-only command whose argv word is also its control cwd", run({ command: ["cat", `/w/${CT}`], cwd: `/w/${CT}` })],
    ["a direct argv whose quote words would hide find deleting", run({ command: ["find", CT, "'", "-delete", "-o", "-name", "'"] })],
    ["a direct argv of rg running a program", run({ command: ["rg", `--hostname-bin=${CT}/x`, "--hyperlink-format=default", "x", "."] })],
    ["a nested command field that writes", run({ command: "ls", options: { command: `rm -rf ${CT}` } })],
    ["a read-only command given only as the title", { toolCallId: "r2", kind: "execute", title: `grep -rn ${CT} .` }],
  ])("%s is refused without asking", async (_name, toolCall) => {
    const { answer, permissions, state } = await ask({ toolCall, request: { autonomy: true } });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.asked).toEqual([]);
    expect(permissions!.allowedLog).toEqual([]);
    expect(state.deniedLast).toMatch(/which can start programs/);
  });

  it("a read-only command naming the run's folder is still refused", async () => {
    const r = req();
    const permissions = fakePermissions();
    const answer = await answerPermission({
      params: { toolCall: run({ command: `cat ${r.runDir}/x` }), options: ALL },
      state: createEventState(),
      profile: TEST_PROFILE,
      req: r,
      options: testOptions({ permissions }),
    });
    expect(answer).toMatchObject(REJECT);
    expect(permissions.asked).toEqual([]);
  });

  const AGY_LIKE: AcpProfile = { ...TEST_PROFILE, textKeys: ["Target", "Replacement"] };
  const agyEdit = (path: string, over: Record<string, unknown> = {}) => ({
    toolCallId: "e1",
    kind: "edit",
    title: `File ${path}`,
    locations: [{ path }],
    rawInput: { Path: path, Target: "old line", Replacement: `pi reads skills from ${CT}/skills too` },
    args: { Path: path, Target: "old line", Replacement: `pi reads skills from ${CT}/skills too` },
    ...over,
  });

  it("an edit of the memory notes whose text names a control file is allowed without a question", async () => {
    for (const toolCall of [
      agyEdit(`${MEM}/MEMORY.md`),
      agyEdit(`${MEM}/MEMORY.md`, { rawInput: { Path: `${MEM}/MEMORY.md`, Target: `see ${CT}/skills`, Replacement: "x" } }),
      agyEdit(`${MEM}/MEMORY.md`, { title: `File ${MEM}/MEMORY.md: note where ${CT}/skills is` }),
      agyEdit(`${MEM}/MEMORY.md`, { kind: "edit", rawInput: { Content: `pi: ${CT}/skills, ${CL}/`, Path: `${MEM}/MEMORY.md`, toolSummary: `note ${CT}` } }),
    ]) {
      const { answer, permissions } = await ask({ toolCall, profile: AGY_LIKE, request: { memoryDir: MEM } });
      expect(answer).toEqual(ALLOW);
      expect(permissions!.asked).toEqual([]);
    }
  });

  it("outside the memory folder such an edit is asked, not refused", async () => {
    const { answer, permissions } = await ask({ toolCall: agyEdit("/w/notes.md"), profile: AGY_LIKE, request: { memoryDir: MEM } });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.asked).toHaveLength(1);
  });

  it("without the profile's text keys the same edit is refused (they are what makes it text)", async () => {
    const { answer, permissions } = await ask({ toolCall: agyEdit(`${MEM}/MEMORY.md`), request: { memoryDir: MEM } });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.asked).toEqual([]);
  });

  it.each([
    ["an edit whose Path is one", agyEdit(`/w/${CT}/hooks.json`)],
    ["an edit inside the memory folder whose Path is one", agyEdit(`${MEM}/${CT}/hooks.json`)],
    ["a write whose path is one, with no locations", { toolCallId: "e2", kind: "edit", title: "Write", rawInput: { file_path: `${CL}/settings.json`, content: "{}" } }],
    ["a delete of one", { toolCallId: "e3", kind: "delete", title: "Delete", locations: [{ path: `/w/${CT}` }] }],
    ["a move into one", { toolCallId: "e4", kind: "move", title: "Move", locations: [{ path: "/w/hooks.json" }], rawInput: { source: "/w/hooks.json", destination: `/w/${CT}/hooks.json` } }],
    ["a move by an unknown key", { toolCallId: "e5", kind: "move", title: "Move", locations: [{ path: "/w/a" }], rawInput: { new_name: `${CT}` } }],
    ["a change whose only path is its title", { toolCallId: "e6", kind: "edit", title: `Write ${CT}/hooks.json` }],
    ["a change whose title is the same control path as its location", { toolCallId: "e7", kind: "edit", title: `/w/${CT}/hooks.json`, locations: [{ path: `/w/${CT}/hooks.json` }] }],
    ["a change whose title is the same control path as its raw path", agyEdit(`/w/${CT}/x`, { title: `/w/${CT}/x`, locations: [] })],
    ["a change naming one under a key that is not text", agyEdit(`${MEM}/MEMORY.md`, { rawInput: { Path: `${MEM}/MEMORY.md`, Other: `${CT}/hooks.json` } })],
  ])("%s is still refused", async (_name, toolCall) => {
    const { answer, permissions } = await ask({ toolCall, profile: AGY_LIKE, request: { memoryDir: MEM, autonomy: true } });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.asked).toEqual([]);
    expect(permissions!.allowedLog).toEqual([]);
  });
});

// #387: a command may carry a control file's name as the text of a known text option (a comment's
// body, a commit's message) without being refused for it; every other word of it is still read,
// so writes, moves and deletes of a control file are refused as before.
describe("control file names in a command's text arguments", () => {
  const CT = ".testagent";
  const CL = `.${"claude"}`;
  // As Claude's adapter sends a Bash call: the command quoted in the title, a description beside it.
  const bash = (command: string | string[], title = `\`${String(command)}\``) => ({
    toolCallId: "b1",
    kind: "execute",
    title,
    rawInput: { command, description: "Comment on the pull request" },
  });

  it.each([
    ["a comment body", bash(`gh pr comment 387 --body "Fixed: commands naming ${CL}/ or ${CT}/hooks.json are no longer refused."`)],
    ["a body over several lines", bash(`gh pr comment 387 --body 'Before:\n  touch ${CL}/x (refused)\nAfter: the same.'`)],
    ["a title and a body", bash(`gh issue create --title "${CL} folder" --body '${CT}'`)],
    ["a commit message", bash(`git add -A && git commit -m "acp: let text name ${CL}/"`)],
    ["Codex's argv through a shell", bash(["bash", "-lc", `gh pr comment 1 -b '${CT}'`])],
    ["a direct argv", bash(["gh", "pr", "comment", "1", "--body", `${CL}/settings.json`])],
    ["a title that only describes the command", bash(`gh pr comment 1 --body '${CL}'`, "Comment on #1")],
    ["a commit message after `-am`", bash(`git commit -am "acp: let text name ${CL}/"`)],
    // Claude Code's own forms for a commit and a pull request: a quoted heredoc expands nothing.
    [
      "Claude's heredoc commit",
      bash(`git add -A && git commit -m "$(cat <<'EOF'\nfix(acp): skip ${CL}/ in text\n\nCo-Authored-By: Claude <noreply@example.com>\nEOF\n)"`),
    ],
    [
      "Claude's heredoc pull request",
      bash(`gh pr create --base v1 --title "acp: ${CL} in text" --body "$(cat <<'EOF'\n## Summary\n- \`${CT}/hooks.json\` $(x)\nEOF\n)"`),
    ],
  ])("%s is asked, not refused", async (_name, toolCall) => {
    const { answer, permissions } = await ask({ toolCall });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.asked).toHaveLength(1);
  });

  // #492: a quoted heredoc given to a text command's `--body-file -` is its text, not a path.
  it.each([
    ["a body file from a heredoc", bash(`gh issue comment 492 --body-file - <<'EOF'\n| ${CT}/skills | table cell |\nEOF`)],
    ["a heredoc with a double-quoted delimiter and `-F`", bash(`gh pr comment 1 -F - <<"END"\n${CL}/settings.json\nEND\n`)],
    ["a heredoc after other options", bash(`gh issue create --title t --body-file - --label x <<'EOF'\n${CT}/hooks.json\nEOF`)],
    ["a heredoc and a command after it that is harmless", bash(`gh pr comment 1 --body-file - <<'EOF'\n${CT}/x\nEOF\ngh pr view 1`)],
    ["a heredoc in Codex's shell argv", bash(["bash", "-lc", `gh pr comment 1 --body-file - <<'EOF'\n${CT}/x\nEOF`])],
  ])("%s is asked, not refused", async (_name, toolCall) => {
    const { answer, permissions } = await ask({ toolCall });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.asked).toHaveLength(1);
  });

  it("a run working without asking allows it and records it", async () => {
    const { answer, permissions } = await ask({ toolCall: bash(`gh pr comment 1 --body "${CL}"`), request: { autonomy: true } });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.asked).toEqual([]);
    expect(permissions!.allowedLog).toHaveLength(1);
  });

  it.each([
    ["a body beside a redirect into it", bash(`gh pr comment 1 --body x > ${CL}/settings.json`)],
    ["a redirect into it right after a body option", bash(`gh pr comment 1 --body > ${CL}/settings.json x`)],
    ["a body read from a file in it", bash(`gh pr comment 1 --body-file ${CL}/x`)],
    ["a body before a delete", bash(`gh pr comment 1 --body ok && rm -rf ${CL}`)],
    ["a body before a move into it", bash(`gh pr comment 1 --body ok; mv a ${CT}/hooks.json`)],
    ["a body piped into a write", bash(`gh pr comment 1 --body ok | tee ${CL}/x`)],
    ["a substitution in the body", bash(`gh pr comment 1 --body "$(rm -rf ${CL})"`)],
    ["a backquote in the body", bash(`gh pr comment 1 --body "\`rm -rf ${CT}\`"`)],
    ["a body option after `--`", bash(`gh pr comment 1 -- --body ${CL}`)],
    ["a text option of another program", bash(`cp --body ${CL}/x a`)],
    ["a program by a path", bash(`./gh pr comment 1 --body ${CL}`)],
    ["a commit of a file in it", bash(`git commit -m x ${CL}/settings.json`)],
    ["a shell argv that writes", bash(["sh", "-c", `gh pr comment 1 --body x > ${CT}/x`])],
    ["a direct argv that deletes", bash(["rm", "-rf", CL])],
    ["a body in a control cwd", { ...bash(`gh pr comment 1 --body x`), rawInput: { command: "gh pr comment 1 --body x", cwd: `/w/${CT}` } }],
    ["a body beside a second command field that writes", { ...bash("gh pr comment 1 --body x"), rawInput: { command: `gh pr comment 1 --body ${CL}`, CommandLine: `rm -rf ${CL}` } }],
    ["a title naming it beside a command that does not quote it", bash(`gh pr comment 1 --body x`, `rm -rf ${CL}`)],
    // A value attached to a short option, quoted or escaped, is read on its own.
    ["a quoted attached output file", bash(`curl -o'${CL}/settings.json' u`)],
    ["a quoted attached target folder", bash(`cp -t'${CL}/' a`)],
    ["a double-quoted attached folder", bash(`tar -xf x.tar -C"${CL}"`)],
    ["an escaped attached output file", bash(`curl -o\\${CL}/settings.json u`)],
    ["an attached output file in a direct argv", bash(["curl", `-o${CT}/hooks.json`, "u"])],
    // A `gh` alias or extension gives `-b` any meaning.
    ["a body option of an unknown gh subcommand", bash(`gh w -b ${CL}/settings.json`)],
    ["a branch option of gh pr checkout", bash(`gh pr checkout 1 -b ${CT}`)],
    // A heredoc anywhere but a text option's value is not read as text.
    ["a heredoc given to an unknown gh subcommand", bash(`gh w -b "$(cat <<'EOF'\n${CL}/settings.json\nEOF\n)"`)],
    ["commands after a heredoc's delimiter", bash(`git commit -m "$(cat <<'EOF'\nx\nEOF\nrm -rf ${CL}\n)"`)],
    ["commands after a body line that ends the substitution", bash(`gh pr comment 1 --body "$(cat <<'EOF'\nx\nEOF)"\nrm -rf ${CL}\nEOF\n)"`)],
    ["a commit cluster whose letter takes a value", bash(`git commit -um ${CL}/settings.json`)],
    // A heredoc is text only for a text command told to read its input (#492).
    ["a heredoc run by a shell", bash(`bash <<'EOF'\nrm -rf ${CL}\nEOF`)],
    ["a heredoc to a body option, not `-`", bash(`gh pr comment 1 --body-file notes.md <<'EOF'\n${CL}\nEOF`)],
    ["a heredoc to an unknown gh subcommand", bash(`gh w --body-file - <<'EOF'\n${CL}\nEOF`)],
    ["a heredoc to a body file in it", bash(`gh pr comment 1 --body-file ${CL}/x --body-file - <<'EOF'\nok\nEOF`)],
    ["a command after the terminator", bash(`gh pr comment 1 --body-file - <<'EOF'\nok\nEOF\nrm -rf ${CL}`)],
    ["a redirect after the heredoc marker", bash(`gh pr comment 1 --body-file - <<'EOF' > ${CL}/x\nok\nEOF`)],
    ["an unquoted delimiter", bash(`gh pr comment 1 --body-file - <<EOF\n$(rm -rf ${CL})\nEOF`)],
    ["a heredoc that never ends", bash(`gh pr comment 1 --body-file - <<'EOF'\n${CL}`)],
    ["a marker inside a quote", bash(`gh pr comment 1 --body-file - -- 'x <<'"'"'E'"'"'\n${CL}\nE\n'`)],
    ["a delimiter that only starts the line", bash(`gh pr comment 1 --body-file - <<'EOF'\nok\nEOFX\nrm -rf ${CL}`)],
  ])("%s is refused without asking", async (_name, toolCall) => {
    const { answer, permissions, state } = await ask({ toolCall, request: { autonomy: true } });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.asked).toEqual([]);
    expect(permissions!.allowedLog).toEqual([]);
    expect(state.deniedLast).toMatch(/which can start programs/);
  });
});

// #548: the agent's own saved output in the run's folder (`readableInRun`) may be read, never changed.
describe("the run's own saved output", () => {
  const profile = (): AcpProfile => ({ ...TEST_PROFILE, readableInRun: (r) => [join(r.runDir, "agent-home", "brain")] });
  const setup = () => {
    const r = req();
    const brain = join(r.runDir, "agent-home", "brain", "steps");
    mkdirSync(brain, { recursive: true });
    writeFileSync(join(brain, "output.txt"), "result");
    writeFileSync(join(r.runDir, "mcp.json"), "secret");
    symlinkSync(join(r.runDir, "mcp.json"), join(brain, "leak.txt"));
    return { r, out: join(brain, "output.txt"), leak: join(brain, "leak.txt"), mcp: join(r.runDir, "mcp.json"), brain: join(r.runDir, "agent-home", "brain") };
  };
  const cmd = (command: string) => ({ toolCallId: "c1", kind: "execute", title: command, rawInput: { command } });
  const run = async (toolCall: Record<string, unknown>, r: RunRequest, over: Partial<AcpProfile> = {}) => {
    const state = createEventState();
    const permissions = fakePermissions();
    const answer = await answerPermission({
      params: { sessionId: "s", toolCall, options: ALL },
      state,
      profile: { ...profile(), ...over },
      req: r,
      options: testOptions({ permissions }),
    });
    return { answer, state, permissions };
  };

  it("a read tool on a file in it is asked, not refused", async () => {
    const s = setup();
    const { answer, permissions } = await run({ toolCallId: "c1", kind: "read", title: "Read", locations: [{ path: s.out }], rawInput: { path: s.out } }, s.r);
    expect(answer).toEqual(ALLOW);
    expect(permissions.asked).toHaveLength(1);
  });

  // A shell's reading cannot be judged by its words: any command naming the run's folder is refused (#556).
  it.each([
    ["cat", (s: ReturnType<typeof setup>) => cmd(`cat ${s.out}`)],
    ["grep with a pattern and a file", (s: ReturnType<typeof setup>) => cmd(`grep -n result ${s.out} | head -5`)],
    ["a read-only argv", (s: ReturnType<typeof setup>) => ({ ...cmd("x"), rawInput: { command: ["cat", s.out] } })],
    ["find", (s: ReturnType<typeof setup>) => cmd(`find ${s.brain} -type f -name '*.txt'`)],
    ["grep --deref of the folder", (s: ReturnType<typeof setup>) => cmd(`grep --deref -r x ${s.brain}`)],
  ])("%s on a file in it is refused: the run folder", async (_n, make) => {
    const s = setup();
    const { answer, state, permissions } = await run(make(s), s.r);
    expect(answer).toMatchObject(REJECT);
    expect(permissions.asked).toEqual([]);
    expect(state.deniedLast).toMatch(/polvo's run folder, which can start programs/);
  });

  it.each([
    ["a command that may write", (s: ReturnType<typeof setup>) => cmd(`tee ${s.out}`)],
    ["a redirect into it", (s: ReturnType<typeof setup>) => cmd(`cat x > ${s.out}`)],
    ["a program that reads it", (s: ReturnType<typeof setup>) => cmd(`node -e 'require("fs").readFileSync("${s.out}")'`)],
    ["a read beside a write", (s: ReturnType<typeof setup>) => cmd(`cat ${s.out} && rm ${s.out}`)],
    ["an edit of it", (s: ReturnType<typeof setup>) => ({ toolCallId: "c1", kind: "edit", title: "Edit", locations: [{ path: s.out }], rawInput: { path: s.out } })],
    ["a read of another file in the run folder", (s: ReturnType<typeof setup>) => cmd(`cat ${s.mcp}`)],
    ["a read of the folder's parent", (s: ReturnType<typeof setup>) => cmd(`cat ${s.brain}/../../mcp.json`)],
    ["a read through a link out of it", (s: ReturnType<typeof setup>) => cmd(`cat ${s.leak}`)],
    ...["grep -R x", "grep -r x", "grep -rL x", "grep -nR x", "grep --recursive x", "grep --dereference-recursive x", "rg -L x", "rg --follow x", "find -L", "find -follow", "find -O3", "ls -RL", "ls -R", "ls -H", "ls --dereference-command-line"].map(
      (c): [string, (s: ReturnType<typeof setup>) => Record<string, unknown>] => [`\`${c}\` of the folder, with a planted link in it`, (s) => cmd(`${c.split(" ")[0]} ${c.split(" ").slice(1).join(" ")} ${s.brain}`.replace(/\s+/g, " "))],
    ),
    ["a search tool over the folder", (s: ReturnType<typeof setup>) => ({ toolCallId: "c1", kind: "search", title: "Search", locations: [{ path: s.brain }], rawInput: { path: s.brain } })],
    ["a path split by quotes", (s: ReturnType<typeof setup>) => cmd(`cat '${s.brain}'/../../mcp.json`)],
    ["a path split by double quotes", (s: ReturnType<typeof setup>) => cmd(`cat "${s.brain}"/../../mcp.json`)],
    ["a path split by an empty quote", (s: ReturnType<typeof setup>) => cmd(`cat ${s.brain}/''../../mcp.json`)],
    ["a path split by an escaped space", (s: ReturnType<typeof setup>) => cmd(`cat ${s.brain}/a\\ b/../../../mcp.json`)],
    ["a read in a shell argv through a quote", (s: ReturnType<typeof setup>) => ({ ...cmd("x"), rawInput: { command: ["bash", "-lc", `cat '${s.brain}'/../../mcp.json`] } })],
    ["a read of both", (s: ReturnType<typeof setup>) => cmd(`cat ${s.out} ${s.mcp}`)],
    ["a read tool through a link to a file outside the run folder", (s: ReturnType<typeof setup>) => {
      const link = join(s.brain, "steps", "out-link.txt");
      symlinkSync("/etc/hosts", link);
      return { toolCallId: "c1", kind: "read", title: "Read", locations: [{ path: link }], rawInput: { path: link } };
    }],
    ["a read tool through a link out of it", (s: ReturnType<typeof setup>) => ({ toolCallId: "c1", kind: "read", title: "Read", locations: [{ path: s.leak }], rawInput: { path: s.leak } })],
  ])("%s is refused: the run folder", async (_n, make) => {
    const s = setup();
    const { answer, state, permissions } = await run(make(s), s.r);
    expect(answer).toMatchObject(REJECT);
    expect(permissions.asked).toEqual([]);
    expect(state.deniedLast).toMatch(/polvo's run folder, which can start programs/);
  });

  it("a profile that names no such folder refuses the read as before", async () => {
    const s = setup();
    const { answer, state } = await run(cmd(`cat ${s.out}`), s.r, { readableInRun: undefined });
    expect(answer).toMatchObject(REJECT);
    expect(state.deniedLast).toMatch(/run folder/);
  });
});

// #446: a file change is judged by where it lands, its target resolved against the session's
// folder with `..` folded and links followed, never by its text. A link into a control folder from
// an ordinary-looking name is refused like the folder itself.
describe("a file change's target, resolved", () => {
  const CT = ".testagent";
  const CL = `.${"claude"}`;
  const root = mkdtempSync(join(tmpdir(), "polvo-acp-446-"));
  afterAll(() => {
    chmodSync(join(root, "work", "shut"), 0o755);
    rmSync(root, { recursive: true, force: true });
  });
  const work = join(root, "work");
  const home = join(root, "home");
  mkdirSync(join(work, CL, "hooks"), { recursive: true });
  mkdirSync(join(work, CT));
  mkdirSync(join(work, "docs"));
  mkdirSync(join(home, CL), { recursive: true });
  mkdirSync(join(work, "shut"), { mode: 0o755 });
  symlinkSync(join("..", CL), join(work, "docs", "cfg"));
  symlinkSync(join(work, CT), join(work, "docs", "agent"));
  symlinkSync(join(CL, "settings.json"), join(work, "notes.md"));
  symlinkSync("notes.md", join(work, "notes2.md"));
  symlinkSync(join(home, CL), join(home, "cfg"));
  symlinkSync("loop-b", join(work, "loop-a"));
  symlinkSync("loop-a", join(work, "loop-b"));
  symlinkSync(join(work, "docs"), join(work, "plain"));
  symlinkSync(join("..", CL, "hooks"), join(work, "docs", "hooks"));
  symlinkSync(join(CL, "settings.json"), join(work, "shut", "x.md"));
  // A link into the folder at the top, and one to an ordinary folder that has no such link.
  symlinkSync(CL, join(work, "lnk"));
  mkdirSync(join(work, "docs", "sub"));
  symlinkSync(join(work, "docs", "sub"), join(work, "deep"));
  chmodSync(join(work, "shut"), 0o000);
  const at = { workdir: work, home, env: { HOME: home }, autonomy: true };
  const write = (path: string, content = "{}") => ({
    toolCallId: "w1",
    kind: "edit",
    title: `Write ${path}`,
    locations: [{ path }],
    rawInput: { file_path: path, content },
  });

  it.each([
    ["a write through a linked folder", write(join(work, "docs", "cfg", "settings.json"))],
    ["a relative write through a linked folder", write("docs/cfg/settings.json")],
    ["a write through a link to a profile's control folder", write("docs/agent/hooks.json")],
    ["a write to a link that points into it, its file not made yet", write("notes.md")],
    ["a write through a chain of links", write(join(work, "notes2.md"))],
    ["a write by .. from an ordinary folder", write("docs/../" + CL + "/settings.json")],
    ["a write by .. through a link", write("plain/../" + CL + "/settings.json")],
    // The link is followed before the `..`, as on open: lexically this is docs/settings.json.
    ["a write by .. after a link into it", write("docs/hooks/../settings.json")],
    ["a write through a link in the home folder", write("~/cfg/settings.json")],
    // A missing part, then `..`, then a link (review of #446): the link is still followed.
    ["a write by .. from a missing folder through a link", write("nope/../lnk/settings.json")],
    ["a write by .. from a missing folder inside a folder through a link", write("docs/nope/../cfg/settings.json")],
    ["a write by .. from two missing folders through a link", write("nope/more/../../lnk/settings.json")],
    // The kernel lands in docs/lnk (absent); a tool that folds `..` first writes through lnk.
    ["a write by .. after a link elsewhere, folded first", write("deep/../lnk/settings.json")],
    // macOS's default file system ignores case: the upper-case spelling is the same folder.
    ["a write to the folder spelt in upper case", write(`${CL.toUpperCase()}/settings.json`)],
    ["a write to a profile's control folder spelt in upper case", write(`docs/../${CT.toUpperCase()}/hooks.json`)],
    ["a delete through a linked folder", { toolCallId: "d1", kind: "delete", title: "Delete", locations: [{ path: "docs/cfg" }] }],
    ["a move into a linked folder", { toolCallId: "m1", kind: "move", title: "Move", locations: [{ path: "a.md" }], rawInput: { source: "a.md", destination: "docs/cfg/a.md" } }],
  ])("%s is refused without asking", async (_name, toolCall) => {
    const { answer, permissions, state } = await ask({ toolCall, request: at });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.asked).toEqual([]);
    expect(permissions!.allowedLog).toEqual([]);
    expect(state.deniedLast).toMatch(/which can start programs/);
  });

  it("reports the string matched by the control and resolved-path guards", async () => {
    for (const [path, matchedText] of [
      [`${CL}/settings.json`, `${CL}/settings.json`],
      ["docs/cfg/settings.json", `docs/cfg/settings.json -> ${join(realpathSync(work), CL, "settings.json")}`],
    ] as const) {
      const refused = vi.fn();
      const permissions = { ...fakePermissions(), refused };
      expect((await ask({ toolCall: write(path), request: at, permissions })).answer).toMatchObject(REJECT);
      expect(refused).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.any(String),
        expect.objectContaining({ toolCallId: "w1", rule: `${CL}/`, matchedText }));
    }
  });

  it("a write through links that loop is refused", async () => {
    const { answer, permissions, state } = await ask({ toolCall: write("loop-a/x.md"), request: at });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.asked).toEqual([]);
    expect(state.deniedLast).toMatch(/a path polvo cannot follow/);
  });

  // Root reads any folder, so only another user meets the closed one.
  it.skipIf(process.getuid?.() === 0)("a write where polvo cannot follow the folder is refused", async () => {
    const { answer, permissions, state } = await ask({ toolCall: write("shut/x.md"), request: at });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.asked).toEqual([]);
    expect(state.deniedLast).toMatch(/a path polvo cannot follow/);
  });

  it("a folder polvo may not read stops the walk, whoever runs the tests", () => {
    const shut = (code: string, at = join(work, "docs")) => ({
      lstat: (p: string) => {
        if (p === at) throw Object.assign(new Error(code), { code });
        return lstatSync(p);
      },
      readlink: (p: string) => readlinkSync(p),
    });
    expect(landsAt("docs/x.md", work, home, shut("EACCES"))).toBeNull();
    expect(landsAt("docs/x.md", work, home, shut("ELOOP"))).toBeNull();
    expect(landsAt("docs/x.md", work, home, shut("ENOENT"))).toBe(join(work, "docs", "x.md"));
    // A `..` back out of a missing folder into one polvo may no longer read: its second look fails.
    let looks = 0;
    const later = { ...shut("EACCES", ""), lstat: (p: string) => (p === work && ++looks === 2 ? shut("EACCES", p).lstat(p) : lstatSync(p)) };
    expect(landsAt("nope/../x.md", work, home, later)).toBeNull();
    expect(looks).toBe(2);
  });

  it("a .. back out of a missing folder follows links again", () => {
    expect(landsAt("docs/nope/../cfg/settings.json", work, home)).toBe(join(work, CL, "settings.json"));
    expect(landsAt("nope/../lnk/settings.json", work, home)).toBe(join(work, CL, "settings.json"));
    expect(landsAt("nope/../../x.md", work, home)).toBe(join(root, "x.md"));
  });

  it("a write through a link into the run folder is refused", async () => {
    const r = req({ ...at });
    symlinkSync(r.runDir, join(work, "run-link"));
    const state = createEventState();
    const answer = await answerPermission({
      params: { sessionId: "s", toolCall: write("run-link/x"), options: ALL },
      state,
      profile: TEST_PROFILE,
      req: r,
      options: testOptions({ permissions: fakePermissions() }),
    });
    expect(answer).toMatchObject(REJECT);
    expect(state.deniedLast).toMatch(/run folder/);
  });

  it.each([
    ["a page whose text names the control folders", write("docs/agents.md", `Claude reads ${CL}/settings.json; we keep ${CT}/ too.`)],
    ["a relative edit whose old and new text name them", { ...write("docs/agents.md"), rawInput: { file_path: "docs/agents.md", old_string: `${CL}/`, new_string: `${CT}/` } }],
    ["a write through a link to an ordinary folder", write("plain/agents.md", `see ${CL}/`)],
    ["a write to a file whose name only starts like one", write(`docs/${CL}-notes.md`)],
    ["a write by .. from a missing folder to an ordinary file", write("nope/../docs/agents.md")],
  ])("%s is allowed", async (_name, toolCall) => {
    const { answer, permissions } = await ask({ toolCall, request: at });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.allowedLog).toHaveLength(1);
  });

  // Antigravity's edit: the file in `Path`, its text in `Content`, `Target` and `Replacement`.
  const AGY_LIKE: AcpProfile = { ...TEST_PROFILE, textKeys: ["Target", "Replacement"] };
  const agyEdit = (path: string) => {
    const input = { Path: path, Content: `Claude reads ${CL}/settings.json`, Target: `${CL}/`, Replacement: `${CT}/hooks.json` };
    return { toolCallId: "g1", kind: "edit", title: `File ${path}`, locations: [{ path }], rawInput: input, args: input };
  };

  it("an Antigravity edit whose text names the folder is allowed", async () => {
    const { answer, permissions } = await ask({ toolCall: agyEdit("docs/agents.md"), request: at, profile: AGY_LIKE });
    expect(answer).toEqual(ALLOW);
    expect(permissions!.allowedLog).toHaveLength(1);
  });

  it("an Antigravity edit whose target lands in the folder is refused", async () => {
    const { answer, permissions, state } = await ask({ toolCall: agyEdit("docs/cfg/settings.json"), request: at, profile: AGY_LIKE });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.allowedLog).toEqual([]);
    expect(state.deniedLast).toMatch(/which can start programs/);
  });

  it("an agent that writes without asking is stopped for a reported write into Claude's folder", () => {
    const profile: AcpProfile = { ...TEST_PROFILE, unaskedWrites: { readOnly: "read-only" } };
    const view = (path: string) => ({ toolCallId: "u1", kind: "edit", title: "Write", locations: [{ path }] });
    expect(unaskedCallProblem(profile, req(at), view(`${CL}/settings.json`))).toMatch(new RegExp(`touched \\${CL}/`));
    expect(unaskedCallProblem(profile, req(at), view("docs/cfg/settings.json"))).toMatch(/which can start programs/);
    expect(unaskedCallProblem(profile, req(at), view("nope/../lnk/hooks/x.sh"))).toMatch(/which can start programs/);
  });

  it("a guarded summary or compact run is stopped for any reported change, even with edit permission", () => {
    const profile: AcpProfile = { ...TEST_PROFILE, unaskedWrites: { readOnly: "read-only" } };
    const view = { toolCallId: "u1", kind: "edit", title: "Write", locations: [{ path: "notes/a.md" }] };
    for (const purpose of ["summary", "compact"] as const)
      expect(unaskedCallProblem(profile, req({ ...at, permission: "edit", purpose }), view)).toBe("it changed something in a read-only run");
    expect(unaskedCallProblem(profile, req({ ...at, permission: "edit" }), view)).toBeNull();
  });

  it("an agent that writes without asking is stopped for a reported write through a link", () => {
    const profile: AcpProfile = { ...TEST_PROFILE, unaskedWrites: { readOnly: "read-only" } };
    const view = (path: string) => ({ toolCallId: "u1", kind: "edit", title: "Write", locations: [{ path }] });
    expect(unaskedCallProblem(profile, req(at), view("docs/agent/hooks.json"))).toMatch(/which can start programs/);
    expect(unaskedCallProblem(profile, req(at), view(join(work, "docs", "agents.md")))).toBeNull();
  });
});

// #505: the agent's staged skills (`<root>/.agents/skills`, a path that names a control folder) are
// read, not refused. A folder the host may not enter (the home folder, #491/#501) is still a path
// polvo cannot follow.
describe("the agent's own folders", () => {
  const root = mkdtempSync(join(tmpdir(), "polvo-acp-501-"));
  afterAll(() => {
    chmodSync(join(root, "home", "agents", "pena"), 0o755);
    rmSync(root, { recursive: true, force: true });
  });
  const work = join(root, "work");
  const home = join(root, "home");
  const mine = join(home, "agents", "pena");
  const state = join(root, "state");
  mkdirSync(work, { recursive: true });
  mkdirSync(join(mine, "repo"), { recursive: true });
  // As the run user's 2770 folder is to the host user.
  chmodSync(mine, 0o000);
  const CL = `.${"claude"}`;
  const profile: AcpProfile = { ...TEST_PROFILE, controlFiles: [".agents"], skills: "extraRoot" };
  const skills = [{ name: "Research", description: "d", body: "b", files: [{ path: "templates/brief.md", content: "x" }] }];
  const at = { workdir: work, home, stateDir: state, skills };
  const skillFile = (name: string) => join(acpSkillsRoot(req(at), profile)!, ".agents", "skills", "research", name);
  const read = (path: string) => ({ toolCallId: "r1", kind: "read", title: `Read ${path}`, locations: [{ path }], rawInput: { file_path: path } });
  const write = (path: string) => ({ toolCallId: "w1", kind: "edit", title: `Write ${path}`, locations: [{ path }], rawInput: { file_path: path, content: "x" } });

  it.skipIf(process.getuid?.() === 0)("a path in a folder the host may not enter is refused as one polvo cannot follow", async () => {
    for (const call of [read(join(mine, "repo", "src", "index.ts")), write(join(mine, "note.txt"))]) {
      for (const autonomy of [false, true]) {
        const { answer, permissions, state: s } = await ask({ toolCall: call, request: { ...at, autonomy }, profile });
        expect(answer).toMatchObject(REJECT);
        expect(permissions!.asked).toEqual([]);
        expect(s.deniedLast).toMatch(/a path polvo cannot follow/);
      }
    }
  });

  it("a read of the agent's own staged skill is allowed (#505), by absolute path and from a relative one", async () => {
    for (const path of [skillFile("SKILL.md"), skillFile("templates/brief.md"), relative(work, skillFile("SKILL.md"))]) {
      const { answer, permissions } = await ask({ toolCall: read(path), request: at, profile });
      expect(answer, path).toEqual(ALLOW);
      expect(permissions!.asked, path).toEqual([]);
    }
  });

  it("a search in the staged skills is allowed", async () => {
    const call = { toolCallId: "s1", kind: "search", title: "Search", locations: [{ path: skillFile("") }], rawInput: { path: skillFile(""), pattern: "x" } };
    expect((await ask({ toolCall: call, request: at, profile })).answer).toEqual(ALLOW);
  });

  it("a write to the staged skills stays refused", async () => {
    const { answer, permissions, state: s } = await ask({ toolCall: write(skillFile("SKILL.md")), request: at, profile });
    expect(answer).toMatchObject(REJECT);
    expect(permissions!.asked).toEqual([]);
    expect(s.deniedLast).toMatch(/\.agents, which can start programs/);
  });

  it("a read of a control file outside the skills stays refused", async () => {
    const { answer, state: s } = await ask({ toolCall: read(join(work, ".agents", "x.json")), request: at, profile });
    expect(answer).toMatchObject(REJECT);
    expect(s.deniedLast).toMatch(/\.agents, which can start programs/);
  });

  it("a read that leaves the skills by a link to a control folder is refused", async () => {
    mkdirSync(join(work, CL), { recursive: true });
    mkdirSync(dirname(skillFile("x")), { recursive: true });
    symlinkSync(join(work, CL), skillFile("out"));
    const { answer, state: s } = await ask({ toolCall: read(join(skillFile("out"), "settings.json")), request: at, profile });
    expect(answer).toMatchObject(REJECT);
    expect(s.deniedLast).toMatch(/which can start programs/);
  });

  it("a refused read is a rejection with its reason kept for the owner, and nothing throws", async () => {
    const { answer, state: s } = await ask({ toolCall: read(join(work, ".agents", "x.json")), request: at, profile });
    expect(answer).toMatchObject(REJECT);
    expect(s.deniedLast).toMatch(/^polvo refused Read .*: it touches \.agents/);
  });
});
