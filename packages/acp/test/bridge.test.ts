// The permission bridge, in its decision order (design §4.3), without a process: options picked by
// kind only, never "always"; polvo's granted tools pass; summary, untrusted and read runs refuse;
// control files refuse; `unasked` runs allow and record; the rest asks the owner.
import { afterAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { answerPermission } from "../src/bridge.js";
import { createEventState } from "../src/events.js";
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
}) {
  const permissions = o.permissions === undefined ? fakePermissions() : o.permissions;
  const state = createEventState();
  const answer = await answerPermission({
    params: { sessionId: "s", toolCall: o.toolCall, options: o.options ?? ALL },
    state,
    profile: TEST_PROFILE,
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
    expect(answerFor(ALL.filter((o) => o.kind !== "allow_once"), true)).toEqual(REJECT);
    expect(answerFor([{ optionId: "a2", kind: "allow_always" }], true)).toEqual({ outcome: { outcome: "cancelled" } });
    expect(answerFor(ALL, false)).toEqual(REJECT);
  });
});

describe("answerPermission", () => {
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
    expect(answer).toEqual(REJECT);
    expect(state.deniedLast).toBe("polvo refused a request it could not read");
    const permissions = fakePermissions();
    permissions.allowed = () => {
      throw new Error("no notice");
    };
    const auto = await ask({ toolCall: exec, request: { runAs: { uid: 4242, gid: 4242 } }, over: { approvals: "auto" }, permissions });
    expect(auto.answer).toEqual(REJECT);
  });

  it("before hardening finished, or after a fatal, refuses even in auto (review L2)", async () => {
    const runAs = { uid: 4242, gid: 4242 };
    const auto = { approvals: "auto" as const };
    expect((await ask({ toolCall: exec, request: { runAs }, over: auto })).answer).toEqual(ALLOW);
    const early = await ask({ toolCall: exec, request: { runAs }, over: auto, ready: () => false });
    expect(early.answer).toEqual(REJECT);
    expect(early.permissions!.asked).toEqual([]);
    expect(early.permissions!.allowedLog).toEqual([]);
    const granted = await ask({ toolCall: { toolCallId: "t2", kind: "other", title: "mcp.polvo.page_publish" }, ready: () => false });
    expect(granted.answer).toEqual(REJECT);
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
    expect(answer).toEqual(REJECT);
    expect(state.deniedLast).toBe("polvo refused touch x: No.");
  });

  it("no allow_once offered: rejected even when the owner would allow", async () => {
    const { answer } = await ask({ toolCall: exec, options: ALL.filter((o) => o.kind !== "allow_once") });
    expect(answer).toEqual(REJECT);
  });

  it("no reject_once offered: cancelled", async () => {
    const { answer } = await ask({
      toolCall: exec,
      options: [{ optionId: "a2", kind: "allow_always" }],
      permissions: fakePermissions({ allow: false, message: "" }),
    });
    expect(answer).toEqual({ outcome: { outcome: "cancelled" } });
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
    // The engine's guarded ask on an agent that cannot run read-only.
    ["a summary run with edit permission", { purpose: "summary", permission: "edit", autonomy: true }],
    ["an untrusted run", { profile: "untrusted" }],
    ["a read run", { permission: "read" }],
  ];
  for (const [name, request] of refusing)
    it(`${name} refuses without asking`, async () => {
      const { answer, permissions } = await ask({ toolCall: exec, request });
      expect(answer).toEqual(REJECT);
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
    expect(answer).toEqual(REJECT);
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
    expect(answer).toEqual(REJECT);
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
    expect(answer).toEqual(REJECT);
  });
});

describe("unasked", () => {
  const o = testOptions({ approvals: "auto" });
  it("never for summary, untrusted, read or a root run user; auto needs no proxy route", () => {
    const user = { runAs: { uid: 1500, gid: 1500 } };
    expect(unasked(req(user), o, TEST_PROFILE)).toBe(true);
    expect(unasked(req({ ...user, purpose: "summary" }), o, TEST_PROFILE)).toBe(false);
    expect(unasked(req({ ...user, permission: "read" }), o, TEST_PROFILE)).toBe(false);
    expect(unasked(req({ runAs: { uid: 0, gid: 0 } }), o, TEST_PROFILE)).toBe(false);
    expect(unasked(req(user), testOptions(), TEST_PROFILE)).toBe(false);
    expect(unasked(req(user), o, { ...TEST_PROFILE, proxyEnv: () => ({}) })).toBe(false);
    expect(unasked(req({ autonomy: true }), testOptions(), TEST_PROFILE)).toBe(true);
  });
});
