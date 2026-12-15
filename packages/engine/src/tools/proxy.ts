// The MCP tool proxy: one loopback HTTP endpoint speaking JSON-RPC, through which every harness
// reaches the app's tools (architecture 7.1, ported from cib:apps/agentd/src/tools/server.ts; no
// MCP SDK). The bearer token is the run: it selects the scope, and with it the grants, the
// origin, the budget meter and the event log. A harness sees only the tools its run was granted.
//
//   POST /mcp                     initialize | ping | tools/list | tools/call | notifications/*
//   POST /broker/git-credential   the credential broker, when one is mounted (computer/broker.ts)
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { clip } from "@polvo/base";
import type { Logger, ToolOutcome } from "@polvo/kernel";
import { z } from "zod";

import type { EngineApprovals } from "../approvals/index.js";
import { BROKER_PATH, hiddenFromComputer, hiddenToolMessage } from "../computer/index.js";
import type { CredentialBroker } from "../computer/index.js";
import type { Extensions, HostTool } from "../extension/index.js";
import type { SecretRedactor } from "../redact/index.js";
import { Holds } from "./hold.js";
import type { ToolReply } from "./hold.js";
import { PERMISSION_TOOL } from "./permission.js";
import type { PermissionTool } from "./permission.js";
import type { EngineTools } from "./pipeline.js";
import { MAX_TOOL_TEXT } from "./pipeline.js";
import type { RunScope, ScopeRegistry } from "./scope.js";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 1024 * 1024;
const BEARER = /^Bearer ([0-9a-f]{64})$/;

export const WAIT_TOOL = "wait";

const WAIT_SCHEMA = {
  type: "object",
  properties: { handle: { type: "string", description: "The handle from a pending answer." } },
  required: ["handle"],
  additionalProperties: false,
};
const PERMISSION_SCHEMA = {
  type: "object",
  properties: {
    tool_name: { type: "string" },
    input: { type: "object" },
    tool_use_id: { type: "string" },
  },
  required: ["tool_name", "input"],
};

export interface ToolProxyDeps {
  host: string;
  port: number;
  scopes: ScopeRegistry;
  tools: EngineTools;
  approvals: EngineApprovals;
  permission: PermissionTool;
  extensions: Extensions;
  redactor: SecretRedactor;
  log: Logger;
  /**
   * The credential broker (agent's computer design 4.2), served on this listener because pool
   * uids already reach it. Absent: its path answers 404 like any other.
   */
  broker?: Pick<CredentialBroker, "handle"> | null;
}

export interface ToolProxy {
  listen(): Promise<{ host: string; port: number; url: string }>;
  /** The URL a harness is given. Throws before `listen`. */
  url(): string;
  /** What `tools/list` answers for a run, by name. For `RunRequest.mcp.tools`. */
  toolNames(scope: RunScope): Promise<string[]>;
  holds: Holds;
  close(): Promise<void>;
}

interface RpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

const refusedReply = (o: Extract<ToolOutcome, { status: "refused" }>): ToolReply => ({
  text: JSON.stringify({ status: "refused", reason: o.reason, message: o.message }),
  isError: true,
});
const errorReply = (message: string): ToolReply => ({
  text: JSON.stringify({ status: "error", message }),
  isError: true,
});

function jsonSchemaOf(schema: z.ZodType): unknown {
  try {
    const out = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
      string,
      unknown
    >;
    delete out.$schema;
    return out.type === "object" ? out : { type: "object", properties: {} };
  } catch {
    // ignore: a schema zod cannot convert is offered as a plain object
    return { type: "object", properties: {} };
  }
}

export function createToolProxy(deps: ToolProxyDeps): ToolProxy {
  const { scopes, tools, approvals, redactor, log } = deps;
  const holds = new Holds();
  let server: Server | null = null;
  let address: { host: string; port: number } | null = null;

  async function hostToolsFor(scope: RunScope, name?: string): Promise<HostTool[]> {
    const out: HostTool[] = [];
    for (const tool of deps.extensions.hostTools()) {
      if (name !== undefined && name !== tool.name) continue;
      // A computer run is not offered the hidden tools (design 7); hidden, not deleted.
      if (hiddenFromComputer(scope.computer, tool.name)) continue;
      try {
        if (!tool.available || (await tool.available(scope))) out.push(tool);
      } catch (err) {
        log.warn(
          { tool: tool.name, err, spaceId: scope.space.id, runId: scope.runId },
          "host tool availability failed",
        );
      }
    }
    return out;
  }

  async function listFor(scope: RunScope) {
    const host = await hostToolsFor(scope);
    const taken = new Set([WAIT_TOOL, PERMISSION_TOOL, ...host.map((t) => t.name)]);
    const list: { name: string; description: string; inputSchema: unknown }[] = [];
    for (const tool of tools.offered(scope.space.id, scope.grants)) {
      if (taken.has(tool.name) || hiddenFromComputer(scope.computer, tool.name)) continue;
      taken.add(tool.name);
      list.push({
        name: tool.name,
        description: tool.description,
        inputSchema: jsonSchemaOf(tool.input),
      });
    }
    for (const tool of host) {
      let description = tool.description;
      if (tool.describe) {
        try {
          description = await tool.describe(scope);
        } catch (err) {
          log.warn(
            { tool: tool.name, err },
            "host tool description failed",
          );
        }
      }
      list.push({ name: tool.name, description, inputSchema: jsonSchemaOf(tool.input) });
    }
    list.push({
      name: WAIT_TOOL,
      description:
        'Waits for a call that answered {"status":"pending","handle":"..."}. Pass that handle. Returns the result, or the same pending answer if it is still not ready.',
      inputSchema: WAIT_SCHEMA,
    });
    if (scope.permissionTool && !scope.autonomous)
      list.push({
        name: PERMISSION_TOOL,
        description:
          "Asks the owner whether a tool call may run. Used by the harness itself, not by the model.",
        inputSchema: PERMISSION_SCHEMA,
      });
    return list;
  }

  // --- one app tool call: events around the pipeline, and the approval wait between its halves --

  async function appToolWork(scope: RunScope, name: string, input: unknown): Promise<ToolReply> {
    const toolCallId = randomUUID();
    const started = Date.now();
    const title = tools.offered(scope.space.id, scope.grants).find((t) => t.name === name)?.title;
    scope.log.append({
      type: "tool.started",
      toolCallId,
      name,
      origin: "app",
      summary: title ?? name,
      input,
      kind: "app",
    });
    let outcome: ToolOutcome;
    try {
      outcome = await tools.invokeForRun(scope, { tool: name, input, toolCallId });
      if (outcome.status === "needs_approval")
        outcome = await afterApproval(scope, name, input, toolCallId, outcome.approvalId);
    } catch (err) {
      outcome = { status: "error", message: redactor.redactError(err) };
    }
    const durationMs = Date.now() - started;
    if (outcome.status === "ok") {
      scope.log.append({ type: "tool.finished", toolCallId, name, ok: true, durationMs });
      return { text: outcome.text, isError: false };
    }
    const message =
      outcome.status === "needs_approval" ? "Still waiting for approval." : outcome.message;
    scope.log.append({
      type: "tool.finished",
      toolCallId,
      name,
      ok: false,
      error: clip(message, 500),
      durationMs,
    });
    if (outcome.status === "refused") return refusedReply(outcome);
    return errorReply(message);
  }

  async function afterApproval(
    scope: RunScope,
    name: string,
    input: unknown,
    toolCallId: string,
    approvalId: string,
  ): Promise<ToolOutcome> {
    const asked = await approvals.view(scope.space, approvalId);
    scope.log.append({
      type: "approval.requested",
      approvalId,
      toolCallId,
      action: asked.action,
      summary: asked.summary,
      ...(asked.details ? { details: asked.details } : {}),
      expiresAt: asked.expiresAt,
    });
    const untilExpiry = new Date(asked.expiresAt).getTime() - Date.now();
    const decided = await approvals.wait(scope.space, approvalId, {
      timeoutMs: Math.max(0, untilExpiry) + 2000,
      signal: scope.signal,
    });
    if (!decided) {
      if (scope.signal.aborted)
        return {
          status: "refused",
          reason: "denied",
          message: "The run ended before this was decided.",
        };
      await approvals.sweep(scope.space);
    }
    // The pipeline reads the row again and consumes it; it is the judge, not this wait.
    return tools.invokeForRun(scope, { tool: name, input, toolCallId, approvalId });
  }

  async function observeRefusal(
    scope: RunScope,
    tool: HostTool,
    reason: "unavailable" | "invalid_input",
  ): Promise<void> {
    try {
      await tool.onRefused?.(scope, reason);
    } catch (err) {
      log.warn(
        { err, tool: tool.name, spaceId: scope.space.id, runId: scope.runId },
        "host tool refusal observer failed",
      );
    }
  }

  async function hostToolWork(scope: RunScope, tool: HostTool, input: unknown): Promise<ToolReply> {
    const toolCallId = randomUUID();
    const started = Date.now();
    const parsed = tool.input.safeParse(input);
    scope.log.append({
      type: "tool.started",
      toolCallId,
      name: tool.name,
      origin: "app",
      summary: parsed.success ? (tool.summarize?.(parsed.data) ?? tool.name) : tool.name,
      input,
      kind: "app",
    });
    const finish = (ok: boolean, text: string, error?: string): ToolReply => {
      scope.log.append({
        type: "tool.finished",
        toolCallId,
        name: tool.name,
        ok,
        ...(error ? { error: clip(error, 500) } : {}),
        durationMs: Date.now() - started,
      });
      return { text, isError: !ok };
    };
    if (!parsed.success) {
      if (tool.onRefused) await observeRefusal(scope, tool, "invalid_input");
      // The message can quote the input: redacted whole, then cut.
      const message = `Invalid input: ${clip(redactor.redact(parsed.error.message), 600)}`;
      return finish(false, errorReply(message).text, message);
    }
    try {
      const result = await tool.call(parsed.data, { scope, toolCallId, signal: scope.signal });
      if (result.ok) {
        const text = JSON.stringify(redactor.redactJson(result.output)) ?? "null";
        return finish(true, text.length > MAX_TOOL_TEXT ? text.slice(0, MAX_TOOL_TEXT) : text);
      }
      const message = redactor.redact(result.message);
      return finish(
        false,
        JSON.stringify({
          status: result.status,
          ...(result.reason ? { reason: result.reason } : {}),
          message,
        }),
        message,
      );
    } catch (err) {
      const message = redactor.redactError(err);
      return finish(false, errorReply(message).text, message);
    }
  }

  async function call(scope: RunScope, params: unknown): Promise<ToolReply | { rpcError: string }> {
    const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
    const name = typeof p.name === "string" ? p.name : "";
    const args = p.arguments ?? {};
    if (!name) return { rpcError: "tools/call needs a tool name" };
    if (scope.signal.aborted) return errorReply("The run is ending.");

    if (name === WAIT_TOOL) return holds.wait(scope, (args as { handle?: unknown } | null)?.handle);
    if (name === PERMISSION_TOOL) {
      // Served whether or not it was listed: a harness that asks is never left without an answer.
      // Not for a harness that asks through `RunPermissions` instead (ACP): its agent never calls
      // this, so the call is the model's, raising cards of its own (review M2).
      if (scope.hostPrompts && !scope.permissionTool) return errorReply("There is no tool named permission.");
      try {
        return await deps.permission.ask(scope, args, p._meta);
      } catch (err) {
        log.error({ err }, "permission tool failed");
        return {
          text: JSON.stringify({ behavior: "deny", message: "The app could not ask the owner." }),
          isError: false,
        };
      }
    }
    // Not listed for a computer run, and not served either when asked by name.
    if (hiddenFromComputer(scope.computer, name))
      return refusedReply({
        status: "refused",
        reason: "unavailable",
        message: hiddenToolMessage(Boolean(scope.checkoutPath)),
      });
    const [host] = await hostToolsFor(scope, name);
    if (host) return holds.hold(scope, hostToolWork(scope, host, args));
    const hidden = deps.extensions.hostTools().find((t) => t.name === name && t.onRefused);
    if (hidden) {
      return holds.hold(
        scope,
        (async () => {
          await observeRefusal(scope, hidden, "unavailable");
          return refusedReply({
            status: "refused",
            reason: "unavailable",
            message: `There is no tool "${name}" in this space.`,
          });
        })(),
      );
    }
    return holds.hold(scope, appToolWork(scope, name, args));
  }

  // --- HTTP and JSON-RPC ------------------------------------------------------------------------

  function send(res: ServerResponse, status: number, body?: unknown): void {
    if (res.writableEnded) return;
    if (body === undefined) {
      res.writeHead(status).end();
      return;
    }
    const text = JSON.stringify(body);
    res.writeHead(status, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(text),
    });
    res.end(text);
  }

  const rpcError = (id: unknown, code: number, message: string) => ({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
  });
  const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });

  function readBody(req: IncomingMessage): Promise<string | null> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let over = false;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          over = true;
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => resolve(over ? null : Buffer.concat(chunks).toString("utf8")));
      req.on("error", () => resolve(null));
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = (req.url ?? "").split("?")[0] ?? "";
    // The credential broker: git smart HTTP, gh, and the push check, besides the old helper path.
    if (
      deps.broker &&
      (url === BROKER_PATH || url.startsWith("/broker/") || url.startsWith("/git/"))
    )
      return deps.broker.handle(req, res);
    if (url !== "/mcp") return send(res, 404, { error: "not found" });
    if (req.method !== "POST") return send(res, 405, { error: "POST only" });
    const token = BEARER.exec(req.headers.authorization ?? "")?.[1];
    const scope = token ? scopes.byToken(token) : undefined;
    // Drain the body before answering so the client sees the status, not a reset.
    const raw = await readBody(req);
    if (!scope) return send(res, 401, { error: "unauthorized" });
    if (raw === null) return send(res, 413, rpcError(null, -32600, "request too large"));

    let rpc: RpcRequest;
    try {
      rpc = JSON.parse(raw) as RpcRequest;
    } catch {
      // ignore: not JSON: answered with a parse error
      return send(res, 400, rpcError(null, -32700, "parse error"));
    }
    if (!rpc || typeof rpc !== "object" || Array.isArray(rpc) || typeof rpc.method !== "string")
      return send(res, 400, rpcError(null, -32600, "invalid request"));
    const { id, method } = rpc;
    // A notification has no id and gets no body.
    if (id === undefined || id === null) return send(res, 202);

    switch (method) {
      case "initialize": {
        const asked = (rpc.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
        const protocolVersion =
          typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked)
            ? asked
            : PROTOCOL_VERSIONS[0];
        return send(
          res,
          200,
          rpcResult(id, {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "polvo", version: "1" },
          }),
        );
      }
      case "ping":
        return send(res, 200, rpcResult(id, {}));
      case "tools/list":
        return send(res, 200, rpcResult(id, { tools: await listFor(scope) }));
      case "tools/call": {
        const reply = await call(scope, rpc.params);
        if ("rpcError" in reply) return send(res, 200, rpcError(id, -32602, reply.rpcError));
        return send(
          res,
          200,
          rpcResult(id, {
            content: [{ type: "text", text: reply.text }],
            ...(reply.isError ? { isError: true } : {}),
          }),
        );
      }
      default:
        return send(res, 200, rpcError(id, -32601, `method not found: ${method}`));
    }
  }

  return {
    holds,
    listen() {
      if (address)
        return Promise.resolve({ ...address, url: `http://${address.host}:${address.port}/mcp` });
      return new Promise((resolve, reject) => {
        const s = createServer((req, res) => {
          handle(req, res).catch((err: unknown) => {
            log.error({ err }, "tool proxy request failed");
            send(res, 500, rpcError(null, -32603, "internal error"));
          });
        });
        // A held call outlives node's default request timeouts.
        s.requestTimeout = 0;
        s.headersTimeout = 30_000;
        s.keepAliveTimeout = 5_000;
        s.once("error", reject);
        s.listen(deps.port, deps.host, () => {
          const a = s.address() as AddressInfo;
          server = s;
          address = { host: deps.host, port: a.port };
          resolve({ ...address, url: `http://${deps.host}:${a.port}/mcp` });
        });
      });
    },
    url() {
      if (!address) throw new Error("the tool proxy is not listening");
      return `http://${address.host}:${address.port}/mcp`;
    },
    async toolNames(scope) {
      return (await listFor(scope)).map((t) => t.name);
    },
    close() {
      const s = server;
      server = null;
      address = null;
      if (!s) return Promise.resolve();
      return new Promise((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections();
      });
    },
  };
}
