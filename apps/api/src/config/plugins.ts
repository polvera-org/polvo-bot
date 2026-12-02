// What plugins see as `HostContext.env`: the kernel's published plugin contract (the harness
// plugins' tables in their READMEs), so it stays a string map. It is built from the parsed
// configuration, so every value in it is already canonical.
import { hkdfSync } from "node:crypto";
import path from "node:path";

import type { HarnessInstaller } from "@polvo/engine";

import type { ApiConfig } from "../config.js";

/** The variable naming a harness CLI: `POLVO_<ID>_BIN`, the recipe id upper-cased, `-` as `_`. */
export const harnessBinVar = (id: string): string =>
  `POLVO_${id.toUpperCase().replace(/-/g, "_")}_BIN`;

/**
 * The harness CLIs by recipe id: `POLVO_<ID>_BIN`, else (where this process manages them,
 * `installer` given) the installed CLI's `current` path. Null: the plugin's own default. The ids
 * are the installer's recipes, plus any set by name.
 */
export function harnessBins(
  config: Pick<ApiConfig, "harness">,
  installer: Pick<HarnessInstaller, "binPath" | "ids"> | null,
): Record<string, string | null> {
  const set = config.harness.bins;
  const ids = new Set([...(installer?.ids() ?? []), ...Object.keys(set)]);
  return Object.fromEntries(
    [...ids].map((id) => [id, set[id] ?? installer?.binPath(id) ?? null] as const),
  );
}

/** `HostContext.env`: the keys compose's `kernelEnv` emitted, from the configuration. */
export function pluginHostEnv(
  config: Pick<
    ApiConfig,
    "isolation" | "hostEnv" | "harness" | "slackApiBase" | "elevenlabsApiBase" | "github" | "credentialsMasterKey" | "voice"
  >,
  o: { buildPath: string[]; installer: Pick<HarnessInstaller, "binPath" | "ids"> | null },
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {
    POLVO_ISOLATION: config.isolation,
    HOME: config.hostEnv.home ?? undefined,
    USER: config.hostEnv.user ?? undefined,
    PATH: config.hostEnv.path ?? undefined,
    POLVO_BUILD_PATH: o.buildPath.join(path.delimiter),
  };
  // POLVO_GITHUB_*: host env only (design §6.8), never plugin settings, so a settings edit cannot
  // redirect the GitHub token; the live check points them at a fake GitHub.
  const passthrough: Record<string, string | null> = {
    // POLVO_CLAUDE_BIN, POLVO_CURSOR_BIN, POLVO_CLAUDE_ACP_BIN, POLVO_CODEX_BIN, ...
    ...Object.fromEntries(
      Object.entries(harnessBins(config, o.installer)).map(([id, bin]) => [harnessBinVar(id), bin]),
    ),
    POLVO_SANDBOX_DOMAINS: config.harness.sandboxDomains,
    POLVO_SLACK_API_BASE: config.slackApiBase,
    POLVO_GITHUB_API_BASE: config.github.apiBase,
    POLVO_GITHUB_GIT_BASE: config.github.gitBase,
    // The Voice calls plugin: ElevenLabs' API base (a fake in dev and tests), and the voice
    // listener's public address, which every ElevenLabs agent is pointed at. Host env only.
    POLVO_ELEVENLABS_API_BASE: config.elevenlabsApiBase,
    POLVO_VOICE_URL: config.voice?.url ?? null,
  };
  for (const [k, v] of Object.entries(passthrough)) if (v) out[k] = v;
  // The GitHub plugin's loop-guard mark key (review R-05): HKDF-SHA256 of the credentials master
  // key, like the per-space credential keys, under its own label. Plugins never see the master key.
  if (config.credentialsMasterKey) out.POLVO_GITHUB_MARK_KEY = githubMarkKey(config.credentialsMasterKey);
  // Never POLVO_PERMISSION_TOOL=unavailable: the engine always serves `permission`.
  return out;
}

function githubMarkKey(masterKeyHex: string): string {
  const ikm = Buffer.from(masterKeyHex, "hex");
  return Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), "polvo/github/run-mark/v1", 32)).toString("hex");
}
