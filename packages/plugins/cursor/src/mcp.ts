// Polvo's tools on a Cursor run: the pieces that do not touch the disk. cursor-agent 2026.11.10
// (homelab, architecture C §4) reads MCP servers only from `$HOME/.cursor/mcp.json`, runs a tool
// only with an `Mcp(<server>:<tool>)` allow in CURSOR_CONFIG_DIR's cli-config.json, and gives up
// on a call after about 60s. `--approve-mcps` widened the shell there, so it is never used.
import { join } from "node:path";

import { MCP_SERVER_NAME, TOOL_NAME_RE, type RunRequest } from "@polvo/kernel";

import { CursorError } from "./errors.js";

/**
 * The HOME of a run with polvo's tools: `<runDir>/cursor-home-<random>`, a new folder for every
 * attempt (`files.ts`). cursor-agent 2026.11.10 reads MCP servers only from
 * `$HOME/.cursor/mcp.json` (not CURSOR_CONFIG_DIR; architecture C §4), and starts every stdio
 * server listed there. So each such attempt gets a HOME of its own, written only by the plugin,
 * and polvo writes its `mcp.json` only there, never into the space's HOME. A run can still write
 * one into the space's HOME, so the harness refuses every run, with tools or without, while the
 * HOME it would otherwise use holds one (`homeExecFiles`, checked before anything is written).
 * A new name per attempt means nothing an earlier attempt left there is reused, and nothing has
 * to be removed first: in users mode the host cannot remove what the run user made inside it, so
 * the engine removes the runDir as the run user at the end.
 */
export const RUN_HOME_PREFIX = "cursor-home-";

/**
 * Package caches a run's tools HOME would otherwise start empty every time: npm, pnpm (its store
 * and metadata) and anything else under XDG_CACHE_HOME. Pointed back at the HOME the
 * run would otherwise use, where runs without tools keep them. A value the env already sets wins.
 * XDG_CONFIG_HOME is left alone: Cursor reads its login from there.
 */
export function withSpaceCaches(
  env: Record<string, string>,
  spaceHome: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const pnpmStore =
    platform === "darwin"
      ? join(spaceHome, "Library", "pnpm", "store")
      : join(spaceHome, ".local", "share", "pnpm", "store");
  const cacheHome = env.XDG_CACHE_HOME ?? join(spaceHome, ".cache");
  const defaults: Record<string, string> = {
    npm_config_cache: join(spaceHome, ".npm"),
    XDG_CACHE_HOME: cacheHome,
    npm_config_store_dir: env.XDG_DATA_HOME ? join(env.XDG_DATA_HOME, "pnpm", "store") : pnpmStore,
  };
  const out = { ...env };
  for (const [k, v] of Object.entries(defaults)) if (!(k in env)) out[k] = v;
  return out;
}

/**
 * The env of a run with polvo's tools: its own `home`, the MCP host kept out of the egress proxy,
 * and package caches in the HOME it would otherwise have had (`env.HOME`, else `spaceHome`).
 */
export const toolsRunEnv = (
  env: Record<string, string>,
  home: string,
  mcpUrl: string,
  spaceHome: string,
): Record<string, string> =>
  withSpaceCaches(withMcpNoProxy({ ...env, HOME: home }, mcpUrl), env.HOME ?? spaceHome);

/** Throws unless every name is a plain tool name: no `*`, `:`, `)` or space can reach a rule. */
export function checkToolNames(tools: string[]): string[] {
  for (const t of tools)
    if (!TOOL_NAME_RE.test(t))
      throw new CursorError(
        "bad_name",
        `refusing app tool name ${JSON.stringify(t)}: not a plain tool name`,
      );
  return tools;
}

/**
 * Throws unless the server is named `MCP_SERVER_NAME`, the name every allow rule uses
 * (`mcpAllow`), and every tool name is plain. One source for the key and the rules.
 */
export function checkMcpServer(mcp: NonNullable<RunRequest["mcp"]>): void {
  if (mcp.name !== MCP_SERVER_NAME)
    throw new CursorError(
      "bad_name",
      `refusing MCP server name ${JSON.stringify(mcp.name)}: polvo's tools are served as "${MCP_SERVER_NAME}"`,
    );
  checkToolNames(mcp.tools);
}

/** `{ mcpServers: { polvo: { url, headers } } }`: the one server, as seen working on 2026.11.10. */
export function mcpJson(mcp: NonNullable<RunRequest["mcp"]>): string {
  checkMcpServer(mcp);
  return `${JSON.stringify(
    {
      mcpServers: {
        [MCP_SERVER_NAME]: { url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } },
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
    // ignore: not a URL, so not a loopback address to exempt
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
