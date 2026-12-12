// Permission requests in two shapes (ACP design 4.2): Claude's MCP prompt (a tool name and its
// input) and an ACP agent's (kind, title, input, diff). One card for both, Claude's byte for byte
// as it was; one `askRequest` behind the MCP tool and the `RunPermissions` service.
import { describe, expect, it } from "vitest";
import type { RunPermissionRequest, SpaceRef } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";

import {
  AUTONOMOUS_NO_PROMPTS,
  MAX_APPROVAL_CHARS,
  createMemoryRuleStore,
  createPermissionTool,
  createRunPermissions,
  createSecretRedactor,
  describePermission,
  parseClaudeRequest,
  tooLongForCard,
} from "../../src/index.js";
import type { EngineApprovals, PermissionCard, PermissionRequestView, RunScope } from "../../src/index.js";

const WORKDIR = "/work/checkout";
const SK = "sk-fake-not-a-real-key-0000";
const redactor = createSecretRedactor({ secrets: [] });
const redact = (text: string) => redactor.redact(text);
const card = (request: PermissionRequestView) => describePermission("Scout", request, WORKDIR, redact);
const acp = (over: Partial<RunPermissionRequest>): RunPermissionRequest => ({
  toolCallId: "call_1",
  toolName: "tool",
  kind: "other",
  title: "",
  input: {},
  ...over,
});

describe("describePermission, Claude's shape (no kind): the cards it always drew", () => {
  // Each expected card is what the card code before the ACP change returned for this input.
  const long = `npm test -- ${"x".repeat(400)}`;
  it.each<[string, Record<string, unknown>, PermissionCard]>([
    [
      "Bash",
      { command: "npm test", description: "Run the tests" },
      {
        action: "Run a command",
        summary: "Scout wants to run: npm test",
        details: [
          { label: "Command", value: "npm test" },
          { label: "Why", value: "Run the tests" },
        ],
      },
    ],
    [
      "Bash",
      { command: long },
      {
        action: "Run a command",
        summary: `Scout wants to run: ${long.slice(0, 299)}…`,
        details: [{ label: "Command", value: long }],
      },
    ],
    [
      "Edit",
      { file_path: "../other/a.ts", old_string: "a", new_string: "b" },
      {
        action: "Change a file",
        summary: "Scout wants to change ../other/a.ts outside its folder",
        details: [{ label: "File", value: "../other/a.ts" }],
      },
    ],
    [
      "NotebookEdit",
      { notebook_path: "n.ipynb" },
      {
        action: "Change a file",
        summary: "Scout wants to change n.ipynb",
        details: [{ label: "File", value: "n.ipynb" }],
      },
    ],
    [
      "Read",
      { file_path: "/work/checkout/a.ts" },
      {
        action: "Read a file",
        summary: "Scout wants to read /work/checkout/a.ts",
        details: [{ label: "Path", value: "/work/checkout/a.ts" }],
      },
    ],
    [
      "Glob",
      { path: "src" },
      { action: "Read a file", summary: "Scout wants to read src", details: [{ label: "Path", value: "src" }] },
    ],
    [
      "WebFetch",
      { url: "https://example.com/x", prompt: "p" },
      {
        action: "Fetch a page",
        summary: "Scout wants to fetch https://example.com/x",
        details: [{ label: "URL", value: "https://example.com/x" }],
      },
    ],
    [
      "WebSearch",
      { query: "polvo" },
      {
        action: "Search the web",
        summary: 'Scout wants to search the web for "polvo"',
        details: [{ label: "Query", value: "polvo" }],
      },
    ],
    [
      "Grep",
      { pattern: "TODO" },
      { action: "Use Grep", summary: "Scout wants to use Grep", details: [{ label: "Input", value: '{"pattern":"TODO"}' }] },
    ],
    [
      "Task",
      { path: "/etc/x", n: 1 },
      {
        action: "Use Task",
        summary: "Scout wants to use Task on /etc/x outside its folder",
        details: [{ label: "Input", value: '{"path":"/etc/x","n":1}' }],
      },
    ],
    [
      "Foo",
      { query: "q" },
      { action: "Use Foo", summary: "Scout wants to use Foo", details: [{ label: "Input", value: '{"query":"q"}' }] },
    ],
  ])("%s %j", (toolName, input, want) => {
    expect(card({ toolName, input })).toEqual(want);
    // As the MCP tool parses it: kind "other", no title. The same card.
    const parsed = parseClaudeRequest({ tool_name: toolName, input, tool_use_id: "toolu_1" }, {});
    expect(card(parsed!)).toEqual(want);
  });
});

describe("describePermission, an ACP agent's shape: the kind decides first", () => {
  it.each<[string, RunPermissionRequest, PermissionCard]>([
    [
      "execute with a command",
      acp({ toolName: "shell", kind: "execute", title: "Run ls", input: { command: "ls -la", description: "List" } }),
      {
        action: "Run a command",
        summary: "Scout wants to run: ls -la",
        details: [
          { label: "Command", value: "ls -la" },
          { label: "Why", value: "List" },
        ],
      },
    ],
    [
      "execute without a command: the title, and the whole input",
      acp({ toolName: "shell", kind: "execute", title: "Terminal", input: { argv: ["ls"] } }),
      { action: "Use Terminal", summary: "Scout wants to use Terminal", details: [{ label: "Input", value: '{"argv":["ls"]}' }] },
    ],
    [
      "edit with a diff",
      acp({ toolName: "edit", kind: "edit", title: "Edit a.ts", input: { file_path: "src/a.ts" }, diff: { path: "src/a.ts", text: "-a\n+b" } }),
      {
        action: "Change a file",
        summary: "Scout wants to change src/a.ts",
        details: [
          { label: "File", value: "src/a.ts" },
          { label: "Change", value: "-a\n+b" },
        ],
      },
    ],
    [
      "delete",
      acp({ toolName: "fs", kind: "delete", input: { path: "old.txt" } }),
      { action: "Change a file", summary: "Scout wants to change old.txt", details: [{ label: "File", value: "old.txt" }] },
    ],
    [
      "move",
      acp({ toolName: "fs", kind: "move", input: { file_path: "a", destination: "b" } }),
      { action: "Change a file", summary: "Scout wants to change a", details: [{ label: "File", value: "a" }] },
    ],
    [
      "read",
      acp({ toolName: "read_file", kind: "read", input: { file_path: "/etc/passwd" } }),
      {
        action: "Read a file",
        summary: "Scout wants to read /etc/passwd outside its folder",
        details: [{ label: "Path", value: "/etc/passwd" }],
      },
    ],
    [
      "search in a folder",
      acp({ toolName: "grep", kind: "search", input: { path: "src", query: "todo" } }),
      { action: "Read a file", summary: "Scout wants to read src", details: [{ label: "Path", value: "src" }] },
    ],
    [
      "search with no folder: the title",
      acp({ toolName: "grep", kind: "search", title: "grep todo", input: { query: "todo" } }),
      { action: "Use grep todo", summary: "Scout wants to use grep todo", details: [{ label: "Input", value: '{"query":"todo"}' }] },
    ],
    [
      "fetch",
      acp({ toolName: "web", kind: "fetch", input: { url: "https://e.example/a" } }),
      {
        action: "Fetch a page",
        summary: "Scout wants to fetch https://e.example/a",
        details: [{ label: "URL", value: "https://e.example/a" }],
      },
    ],
    [
      "think",
      acp({ toolName: "think", kind: "think", title: "Thinking" }),
      { action: "Use Thinking", summary: "Scout wants to use Thinking", details: [{ label: "Input", value: "{}" }] },
    ],
    [
      "other, no title: the tool name",
      acp({ toolName: "mcp_tool", kind: "other" }),
      { action: "Use mcp_tool", summary: "Scout wants to use mcp_tool", details: [{ label: "Input", value: "{}" }] },
    ],
  ])("%s", (_name, request, want) => {
    expect(card(request)).toEqual(want);
  });

  it("names the diff's file when the input has none, and cuts a long diff to a card", () => {
    const c = card(acp({ kind: "edit", diff: { path: "/etc/hosts", text: "x".repeat(3000) } }));
    expect(c.action).toBe("Change a file");
    expect(c.summary).toBe("Scout wants to change /etc/hosts outside its folder");
    const change = c.details.find((d) => d.label === "Change")!.value;
    expect(change).toHaveLength(MAX_APPROVAL_CHARS);
    expect(change.endsWith("…")).toBe(true);
  });

  it("cuts a long title on the card", () => {
    expect(card(acp({ title: "t".repeat(300) })).action).toBe(`Use ${"t".repeat(199)}…`);
  });

  it("redacts what it cuts whole first: a key across a cut leaves no piece on the card", () => {
    // An obviously fake key starting 9 characters before each cut: cut first, `sk-fake-` stays.
    const across = (cut: number, head = "") => `${head}${"x".repeat(cut - 10 - head.length)} ${SK}`;
    const detail = (c: PermissionCard, label: string) => c.details.find((d) => d.label === label)!.value;
    const run = card(acp({ kind: "execute", input: { command: across(300), description: across(500) } }));
    const cut = [
      run.summary,
      detail(run, "Why"),
      card(acp({ kind: "fetch", input: { url: across(300, "https://example.test/?q=") } })).summary,
      card(acp({ toolName: "web_search", input: { query: across(200) } })).summary,
      card(acp({ title: across(200) })).action,
      detail(card(acp({ kind: "edit", diff: { path: "a.ts", text: across(MAX_APPROVAL_CHARS) } })), "Change"),
    ];
    for (const text of cut) expect(text).not.toContain("sk-fake");
  });
});

describe("tooLongForCard with a kind", () => {
  it("lets a file kind through on its path alone, as Claude's file tools", () => {
    const big = "c".repeat(10_000);
    expect(tooLongForCard(acp({ kind: "edit", input: { file_path: "a.ts", content: big } }))).toBeNull();
    expect(tooLongForCard(acp({ kind: "read", input: { path: "a.ts", extra: big } }))).toBeNull();
    // No file kind: the whole input is the card, so it must fit.
    expect(tooLongForCard(acp({ kind: "other", input: { path: "a.ts", content: big } }))).toMatch(/smaller steps/);
    expect(tooLongForCard(acp({ kind: "execute", input: { command: `echo ${big}` } }))).toMatch(/script file/);
    expect(tooLongForCard(acp({ kind: "fetch", input: { url: `https://e.example/${big}` } }))).toMatch(/url/);
  });
});

describe("parseClaudeRequest", () => {
  it("reads Claude's prompt, its tool use id from the arguments or _meta", () => {
    expect(parseClaudeRequest({ tool_name: "Bash", input: { command: "ls" }, tool_use_id: "toolu_1" }, {})).toEqual({
      toolCallId: "toolu_1",
      toolName: "Bash",
      kind: "other",
      title: "",
      input: { command: "ls" },
    });
    expect(
      parseClaudeRequest({ tool_name: "Bash", input: {} }, { "claudecode/toolUseId": "toolu_2" })?.toolCallId,
    ).toBe("toolu_2");
    expect(parseClaudeRequest({ tool_name: "Bash", input: {} }, null)?.toolCallId).toBeNull();
  });

  it("is null for anything that is not a prompt", () => {
    for (const args of [null, "x", [], {}, { tool_name: "Bash" }, { input: {} }, { tool_name: "", input: {} }, { tool_name: "Bash", input: [] }])
      expect(parseClaudeRequest(args, {})).toBeNull();
  });
});

describe("askRequest", () => {
  it("refuses a run that works without asking before any card or rule", async () => {
    const untouched = new Proxy({} as EngineApprovals, {
      get: (_t, name) => () => {
        throw new Error(`approvals.${String(name)} was called`);
      },
    });
    const tool = createPermissionTool({ approvals: untouched, rules: createMemoryRuleStore(), redactor });
    const answer = await tool.askRequest({ autonomous: true, log: { append() {} } } as unknown as RunScope, acp({ kind: "execute", input: { command: "ls" } }));
    expect(answer).toEqual({ allow: false, message: AUTONOMOUS_NO_PROMPTS });
  });
});

describe("createRunPermissions", () => {
  const space = { id: "s1", schemaName: "space_s1", slug: "s1" } as SpaceRef;
  const other = { id: "s2", schemaName: "space_s2", slug: "s2" } as SpaceRef;
  const request = acp({ kind: "execute", input: { command: "npm test" } });

  function setup(askRequest: (scope: RunScope, r: RunPermissionRequest) => Promise<{ allow: boolean; message: string }>) {
    const appended: unknown[] = [];
    const scope = {
      space,
      runId: "r1",
      agentName: "Scout",
      workdir: WORKDIR,
      log: { append: (e: unknown) => appended.push(e) },
    } as unknown as RunScope;
    const log = createMemoryLogger();
    const service = createRunPermissions({
      scopes: { byRun: (id) => (id === "r1" ? scope : undefined) },
      permission: { askRequest },
      redactor,
      log,
    });
    return { service, scope, appended, log };
  }

  it("asks through askRequest with the run's own scope", async () => {
    const seen: RunScope[] = [];
    const { service, scope } = setup((s) => {
      seen.push(s);
      return Promise.resolve({ allow: true, message: "ok" });
    });
    expect(await service.ask(space, "r1", request)).toEqual({ allow: true, message: "ok" });
    expect(seen).toEqual([scope]);
  });

  it("refuses an unknown run, and a run of another space, without asking", async () => {
    const { service } = setup(() => Promise.reject(new Error("must not be asked")));
    expect(await service.ask(space, "nope", request)).toEqual({ allow: false, message: "That run is not running." });
    expect(await service.ask(other, "r1", request)).toEqual({ allow: false, message: "That run is not running." });
  });

  it("never rejects: a failure is a refusal, logged", async () => {
    const { service, log } = setup(() => Promise.reject(new Error("db down")));
    expect(await service.ask(space, "r1", request)).toEqual({ allow: false, message: "The app could not ask the owner." });
    expect(log.entries.some((e) => e.level === "error" && e.msg === "permission request failed")).toBe(true);
  });

  it("allowed: one notice on the run, what and where, and nothing for an unknown run", () => {
    const { service, appended } = setup(() => Promise.reject(new Error("must not be asked")));
    service.allowed(space, "r1", request);
    service.allowed(space, "nope", request);
    service.allowed(other, "r1", request);
    expect(appended).toEqual([
      {
        type: "notice",
        code: "auto_approved",
        message: "Run a command: Scout wants to run: npm test",
        toolCallId: "call_1",
      },
    ]);
  });

  it("allowed: the summary is redacted whole before its cut", () => {
    const { service, appended } = setup(() => Promise.reject(new Error("must not be asked")));
    // The file path puts an obviously fake key across the notice's 300-character cut.
    const file = `src/${"x".repeat(264)} ${SK}`;
    service.allowed(space, "r1", acp({ kind: "edit", input: { file_path: file } }));
    expect((appended[0] as { message: string }).message).not.toContain("sk-fake");
  });

  it("allowed: the summary is cut at 300 characters", () => {
    const { service, appended } = setup(() => Promise.reject(new Error("must not be asked")));
    service.allowed(space, "r1", acp({ kind: "edit", input: { file_path: `src/${"d/".repeat(300)}a.ts` } }));
    const message = (appended[0] as { message: string }).message;
    expect(message.startsWith("Change a file: Scout wants to change src/d/")).toBe(true);
    expect(message).toHaveLength("Change a file: ".length + 300);
  });
});
