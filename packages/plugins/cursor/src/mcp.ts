// Polvo's tools on a Cursor run: the pieces that do not touch the disk. cursor-agent 2026.11.10
// (homelab, architecture C §4) reads MCP servers only from `$HOME/.cursor/mcp.json`, runs a tool
// only with an `Mcp(<server>:<tool>)` allow in CURSOR_CONFIG_DIR's cli-config.json, and gives up
// on a call after about 60s. `--approve-mcps` widened the shell there, so it is never used.
import { join } from "node:path";

import { MCP_SERVER_NAME, TOOL_NAME_RE, type RunRequest } from "@polvo/kernel";

/**
 * The HOME of a run with polvo's tools. cursor-agent 2026.11.10 reads MCP servers only from
 * `$HOME/.cursor/mcp.json` (not CURSOR_CONFIG_DIR; architecture C §4), and starts every stdio
 * server listed there. So each such run gets a HOME of its own, written only by the plugin and
 * removed at the end, and polvo writes its `mcp.json` only there, never into the space's HOME.
 * A run can still write one into the space's HOME, so the harness refuses every run, with tools
 * or without, while the HOME it would otherwise use holds one (`homeExecFiles`, checked before
 * anything is written).
 */
export const runHomeFor = (req: Pick<RunRequest, "runDir">): string =>
  join(req.runDir, "cursor-home");

/** Throws unless every name is a plain tool name: no `*`, `:`, `)` or space can reach a rule. */
export function checkToolNames(tools: string[]): string[] {
  for (const t of tools)
    if (!TOOL_NAME_RE.test(t))
      throw new Error(`refusing app tool name ${JSON.stringify(t)}: not a plain tool name`);
  return tools;
}

/** `{ mcpServers: { polvo: { url, headers } } }`: the one server, as seen working on 2026.11.10. */
export function mcpJson(mcp: NonNullable<RunRequest["mcp"]>): string {
  return `${JSON.stringify(
    {
      mcpServers: {
        [mcp.name]: { url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } },
      },
    },
    null,
    2,
  )}\n`;
}

/** The allow rule for one app tool: `Mcp(polvo:<tool>)`, the form seen working on 2026.11.10. */
export const mcpAllow = (tool: string): string => `Mcp(${MCP_SERVER_NAME}:${tool})`;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * `env` with the MCP proxy's host in NO_PROXY/no_proxy when the run goes through the egress
 * proxy. The engine's env already lists loopback there (`buildHarnessEnv`); this keeps it so
 * whatever built the env. Only a loopback host is ever added: anything else stays behind the proxy.
 */
export function withMcpNoProxy(
  env: Record<string, string>,
  mcpUrl: string,
): Record<string, string> {
  const proxied = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"].some((k) => env[k]);
  let host: string;
  try {
    host = new URL(mcpUrl).hostname;
  } catch {
    return env;
  }
  if (!proxied || !LOOPBACK.has(host)) return env;
  const bare = host.replace(/^\[|\]$/g, "");
  const out = { ...env };
  for (const k of ["NO_PROXY", "no_proxy"]) {
    const list = (env[k] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.includes(bare)) out[k] = [...list, bare].join(",");
  }
  return out;
}
