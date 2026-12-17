// The engine's slice of the configuration: the host settings `loadConfig` parses
// (`engineSettingsFrom`), and the whole `EngineConfig` compose hands the engine (`engineConfigOf`).
// The engine never reads an environment.
import { DEFAULT_ENGINE_CONFIG, DEFAULT_MIN_FREE_GB } from "@polvo/engine";
import type { EngineConfig, EngineHostSettings } from "@polvo/engine";

import type { ApiConfig } from "../config.js";
import type { Reader } from "./read.js";

/** Bounds the research stages (15 min) and anything else an automation step runs. */
export const TOOL_TIMEOUT_MS = 16 * 60_000;

const DEFAULT_SANDBOX_REGISTRY = "registry.npmjs.org";

/**
 * `POLVO_AUTONOMY`, `POLVO_COMPUTER`, `POLVO_MIN_FREE_GB`, `POLVO_MODEL_PROXY`,
 * `POLVO_MODEL_PROXY_PORT`, `POLVO_SANDBOX_REGISTRY`, `POLVO_CHECK_TIMEOUT_MS` and
 * `POLVO_SANDBOX_CONCURRENCY`. The last three numbers are lenient: a bad value is a warning and the
 * default applies, as before.
 */
export function engineSettingsFrom(r: Reader, problems: string[]): EngineHostSettings {
  const lower = (name: string) => (r.str(name) ?? "").toLowerCase();
  const autonomy = lower("POLVO_AUTONOMY");
  const modelProxyPort = r.intOr("POLVO_MODEL_PROXY_PORT", undefined, 0);
  const checkTimeoutMs = r.intOr("POLVO_CHECK_TIMEOUT_MS", undefined, 1);
  const sandboxConcurrency = r.intOr("POLVO_SANDBOX_CONCURRENCY", undefined, 1);
  return {
    // Off unless unset, empty or `on`: a value nobody meant fails closed.
    autonomyOff: !(autonomy === "" || autonomy === "on"),
    // On only for `on`: off by default, and a value nobody meant fails closed.
    computerOn: lower("POLVO_COMPUTER") === "on",
    minFreeGb: minFreeGbFrom(r, problems),
    modelProxyOff: lower("POLVO_MODEL_PROXY") === "off",
    // Set (even to nothing): that list. Unset: the npm registry.
    sandboxRegistry:
      r.raw("POLVO_SANDBOX_REGISTRY") === undefined ? [DEFAULT_SANDBOX_REGISTRY] : r.list("POLVO_SANDBOX_REGISTRY"),
    ...(modelProxyPort !== undefined ? { modelProxyPort } : {}),
    ...(checkTimeoutMs !== undefined ? { checkTimeoutMs } : {}),
    ...(sandboxConcurrency !== undefined ? { sandboxConcurrency } : {}),
    protectedBranches: r.list("POLVO_PROTECTED_BRANCHES"),
  };
}

/** `POLVO_MIN_FREE_GB`: a number of GB, 0 turns the watermark off. Default 5. */
function minFreeGbFrom(r: Reader, problems: string[]): number {
  const v = r.str("POLVO_MIN_FREE_GB");
  if (v === null) return DEFAULT_MIN_FREE_GB;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);
  problems.push(`POLVO_MIN_FREE_GB must be a number of GB, for example 5 (0 turns it off) (got "${v}").`);
  return DEFAULT_MIN_FREE_GB;
}

/** The engine's configuration: its defaults, then the API's, then `over` (tests: short timeouts). */
export function engineConfigOf(c: ApiConfig, dataDir: string, over: Partial<EngineConfig> = {}): EngineConfig {
  return {
    ...DEFAULT_ENGINE_CONFIG,
    ...c.engine,
    dataDir,
    isolation: c.isolation,
    sandcrab: c.sandcrab != null,
    workspaceContainer: c.workspaceContainer,
    maxRuns: c.maxRuns,
    mcpPort: c.ports.mcp,
    egressAllow: c.egressAllow,
    egressTrusted: c.egressTrusted,
    toolTimeoutMs: TOOL_TIMEOUT_MS,
    harnessUser: c.isolation === "none" ? c.hostEnv.user : null,
    githubGitBase: c.github.gitBase,
    githubApiBase: c.github.apiBase,
    untrustedPool: c.untrustedPool,
    agentPool: c.agentPool,
    testPgUrl: c.testPgUrl ?? null,
    ...over,
  };
}
