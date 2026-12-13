// The tool list by tier (agent's computer design 7): a computer run is not offered the proposal
// and GitHub chat tools, and is refused them when it asks by name. A standard run keeps them all.
import { request } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { z } from "zod";

import {
  COMPUTER_HIDDEN_TOOLS,
  computerToolNames,
  hiddenFromComputer,
} from "../../src/computer/index.js";
import { ScopeRegistry, createToolProxy } from "../../src/tools/index.js";
import type { RunScope, ToolProxy, ToolProxyDeps } from "../../src/tools/index.js";

const ALL = [
  "spawn",
  "git_status",
  "propose_pull_request",
  "update_pull_request",
  "withdraw_pull_request",
  "list_pull_requests",
  "github_list_prs",
  "github_comment",
  "github_label",
  "github_review_pr",
  "slack_post",
  "page_deploy",
  "search_web",
];

describe("hidden from a computer run", () => {
  it("the eight of design 7, and only with the box grant", () => {
    expect([...COMPUTER_HIDDEN_TOOLS].sort()).toEqual(
      [
        "git_status",
        "github_comment",
        "github_label",
        "github_list_prs",
        "list_pull_requests",
        "propose_pull_request",
        "update_pull_request",
        "withdraw_pull_request",
      ].sort(),
    );
    expect(computerToolNames({ box: true, credential: true }, ALL)).toEqual([
      "spawn",
      "github_review_pr",
      "slack_post",
      "page_deploy",
      "search_web",
    ]);
    // Box only (autofix, later) hides the same.
    expect(computerToolNames({ box: true, credential: false }, ALL)).toHaveLength(5);
  });

  it("a standard run keeps every tool", () => {
    expect(computerToolNames(null, ALL)).toEqual(ALL);
    expect(computerToolNames(undefined, ALL)).toEqual(ALL);
    expect(computerToolNames({ box: false, credential: false }, ALL)).toEqual(ALL);
    expect(hiddenFromComputer(null, "propose_pull_request")).toBe(false);
  });
});

describe("the tool proxy filters by the run's tier", () => {
  const log = createMemoryLogger();
  const scopes = new ScopeRegistry();
  const invoked: string[] = [];
  const refusals: { runId: string; reason: string }[] = [];
  let proxy: ToolProxy;
  let url: string;

  const appTool = (name: string) => ({
    name,
    title: name,
    description: `The ${name} tool.`,
    input: z.object({}),
  });
  const hostTool = (name: string) => ({
    name,
    description: `The ${name} tool.`,
    input: z.object({}),
    call: () => {
      invoked.push(name);
      return Promise.resolve({ ok: true as const, output: { done: name } });
    },
  });

  beforeAll(async () => {
    const deps = {
      host: "127.0.0.1",
      port: 0,
      scopes,
      tools: {
        offered: () =>
          ["github_comment", "github_label", "github_list_prs", "slack_post"].map(appTool),
        invokeForRun: (_scope: RunScope, call: { tool: string }) => {
          invoked.push(call.tool);
          return Promise.resolve({ status: "ok", output: null, text: "ok", costMicrousd: 0 });
        },
      },
      extensions: {
        hostTools: () => [
          ...["git_status", "propose_pull_request", "list_pull_requests", "spawn"].map(hostTool),
          {
            ...hostTool("diagnostics_example"),
            input: z.object({ limit: z.number() }),
            available: (scope: RunScope) => !scope.computer,
            onRefused: (scope: RunScope, reason: string) => {
              refusals.push({ runId: scope.runId, reason });
              if (reason === "unavailable") throw new Error("observer unavailable");
            },
          },
        ],
      },
      redactor: {
        redactError: (e: unknown) => String(e),
        redact: (t: string) => t,
        redactJson: (v: unknown) => v,
      },
      log,
    } as unknown as ToolProxyDeps;
    proxy = createToolProxy(deps);
    ({ url } = await proxy.listen());
  });
  afterAll(async () => {
    await proxy.close();
  });

  function scopeOf(computer: RunScope["computer"]): string {
    const scope = {
      space: { id: "space-a", schemaName: "space_a" },
      runId: `run-${Math.random()}`,
      grants: { tools: [], credentials: [] },
      permissionTool: false,
      holdMs: 1000,
      autonomous: computer?.box === true,
      computer,
      log: { append: () => undefined },
      signal: new AbortController().signal,
      watchdog: { pause: () => undefined, resume: () => undefined },
    } as unknown as RunScope;
    return scopes.issue(scope).token;
  }

  function rpc(token: string, method: string, params?: unknown): Promise<{ result?: unknown }> {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    return new Promise((resolve, reject) => {
      const req = request(
        url,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        },
        (res) => {
          let text = "";
          res.on("data", (c: Buffer) => (text += c.toString("utf8")));
          res.on("end", () => resolve(JSON.parse(text) as { result?: unknown }));
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }

  const names = async (token: string) =>
    ((await rpc(token, "tools/list")).result as { tools: { name: string }[] }).tools.map(
      (t) => t.name,
    );

  it("a standard run is listed every tool, as before", async () => {
    const listed = await names(scopeOf(null));
    for (const n of ["github_comment", "github_label", "github_list_prs", "git_status"])
      expect(listed).toContain(n);
    expect(listed).toContain("propose_pull_request");
  });

  it("a computer run is listed none of the hidden ones", async () => {
    const listed = await names(scopeOf({ box: true, credential: true }));
    for (const n of COMPUTER_HIDDEN_TOOLS) expect(listed).not.toContain(n);
    expect(listed).toEqual(expect.arrayContaining(["slack_post", "spawn", "wait"]));
  });

  it("a computer run that calls a hidden tool by name is refused, and nothing runs", async () => {
    const token = scopeOf({ box: true, credential: true });
    for (const name of ["github_comment", "propose_pull_request"]) {
      const r = (await rpc(token, "tools/call", { name, arguments: {} })).result as {
        content: { text: string }[];
        isError?: boolean;
      };
      expect(r.isError).toBe(true);
      expect(JSON.parse(r.content[0]!.text)).toMatchObject({
        status: "refused",
        reason: "unavailable",
      });
    }
    expect(invoked).toEqual([]);
  });

  it("observes only dispatch refusals and denies even when the observer fails", async () => {
    const disabled = scopeOf({ box: true, credential: true });
    const enabled = scopeOf(null);
    expect(await names(disabled)).not.toContain("diagnostics_example");
    expect(await names(enabled)).toContain("diagnostics_example");
    expect(refusals).toEqual([]);
    for (const token of [disabled, enabled]) {
      const reply = await rpc(token, "tools/call", {
        name: "diagnostics_example",
        arguments: { limit: "invalid", runId: "forged" },
      });
      expect(reply.result).toMatchObject({ isError: true });
      expect(JSON.stringify(reply)).not.toContain("observer unavailable");
    }
    expect(invoked).toEqual([]);
    expect(refusals).toEqual([
      { runId: scopes.byToken(disabled)!.runId, reason: "unavailable" },
      { runId: scopes.byToken(enabled)!.runId, reason: "invalid_input" },
    ]);
  });
});
