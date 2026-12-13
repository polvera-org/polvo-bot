// The one place `apps/api` names its first-party plugins (H-06). Everything else the host shows
// about a plugin (abilities, needs, contributions while off, setup guide, market listings, icon)
// comes from the plugin object itself (`plugin.facts`, `manifest.icon`), through the kernel. A
// new plugin is one entry here; `test/kernel-registry.test.ts` fails if another `src` file imports
// a plugin package.
import { APPROVALS_KEY } from "@polvo/acp";
import { bundles } from "@polvo/bundles";
import { InstallFailure, claudeRecipe, cursorRecipe, npmRecipe } from "@polvo/engine";
import type { HarnessLoginRecipe, HarnessRecipe } from "@polvo/engine";
import type { Harness, Plugin } from "@polvo/kernel";
import {
  ANTIGRAVITY_CLI_PIN,
  antigravityLoginRecipe,
  antigravityPlugin,
  antigravityRecipe,
} from "@polvo/plugin-antigravity";
import {
  CLAUDE_ACP_PIN,
  CLAUDE_CLI_PIN,
  CLAUDE_PLUGIN_ID,
  CLAUDE_TOKEN_SLOT,
  SETUP_TOKEN_FAILURES,
  SETUP_TOKEN_HOSTS,
  checkSignInCode,
  claudePlugin,
  codeKeystrokes,
  createClaudeHarness,
  createScreen,
  fixedAuth as fixedClaudeAuth,
  readSetupToken,
  setupTokenCommand,
} from "@polvo/plugin-claude";
import { CODEX_PIN, codexLoginRecipe, codexPlugin } from "@polvo/plugin-codex";
import { CRABAGENT_CLI_PIN, crabagentPlugin, crabagentRecipe } from "@polvo/plugin-crabagent";
import {
  CURSOR_CLI_PIN,
  createCursorHarness,
  cursorPlugin,
  fixedAuth as fixedCursorAuth,
} from "@polvo/plugin-cursor";
import { createElevenLabsPlugin } from "@polvo/plugin-elevenlabs";
import { createGithubPlugin } from "@polvo/plugin-github";
import { PI_PIN, piPlugin } from "@polvo/plugin-pi";
import { createResearchPlugin } from "@polvo/plugin-research";
import { slackPlugin } from "@polvo/plugin-slack";

/**
 * The GitHub plugin's process-wide services, for `modules/github/github.routes.ts` (contract
 * §1). Re-exported here so no other file imports a plugin package.
 */
export {
  GitHubControl,
  GitHubLookup,
  GitHubOff,
  GithubError,
  GitHubWork,
  NoToken,
  isGithubError,
  missingConnection,
  type GitHubControlService,
  type GitHubLookupService,
  type GitHubWorkService,
  type GithubSeenRepo,
  type InAppAnswer,
} from "@polvo/plugin-github";

/**
 * The Voice calls plugin's process-wide service, for the calls routes (voice calls plan §8). The
 * voice route reads the kernel's `VoiceKeys` and `VoiceControl`, which the plugin also provides.
 * `modelSettings` reads the plugin's fast model from its settings, for the hang-up's summary. The
 * prompt's caps size what a call start reads for the talker (`CallContext`).
 */
export {
  ElevenLabsControl,
  MAX_PROMPT_CHAT_LAST_CHARS,
  MAX_PROMPT_CHAT_LINES,
  MAX_PROMPT_CHAT_LINES_CHARS,
  MAX_PROMPT_CHAT_LINE_CHARS,
  MAX_PROMPT_CHAT_SUMMARY_CHARS,
  MAX_PROMPT_MEMORY_CHARS,
  PLUGIN_ID as ELEVENLABS_PLUGIN_ID,
  isElevenLabsError,
  modelSettings as voiceModelSettings,
  type CallContext,
  type ElevenLabsControlService,
  type ElevenLabsErrorCode,
  type EnsuredAgent,
  type VoiceStatus,
} from "@polvo/plugin-elevenlabs";

/** The settings key of a harness plugin's approvals choice (`ask` or `auto`), for the plugins route. */
export { APPROVALS_KEY };

export interface FirstPartyOverrides {
  /** Replaces the harness plugins (tests: the kernel's fake harness). */
  harnesses?: Plugin[];
  /** Replaces Slack (tests: one pointed at the plugin's fake). */
  slack?: Plugin;
  /** Replaces Research (tests: one over the plugin's fake clients). */
  research?: Plugin;
  /** Replaces Voice calls (tests: one pointed at the plugin's fake ElevenLabs). Null leaves it out. */
  voice?: Plugin | null;
}

/** The plugins this host ships, in load order. `bundles` is the core catalog (the market). */
export function firstPartyPlugins(o: FirstPartyOverrides = {}): Plugin[] {
  return [
    // Codex, Antigravity, crabagent and pi are off until the owner switches them on
    // (`defaultEnabled: false`). crabagent and pi have an install recipe but no sign-in: an API
    // key in a secret field (#264, #296).
    ...(o.harnesses ?? [claudePlugin, cursorPlugin, codexPlugin, antigravityPlugin, crabagentPlugin, piPlugin]),
    o.slack ?? slackPlugin,
    o.research ?? createResearchPlugin(),
    // GitHub reads POLVO_GITHUB_API_BASE / _GIT_BASE from the host env at load (tests: the fake).
    createGithubPlugin(),
    // Voice calls, off until switched on: POLVO_VOICE_URL and POLVO_ELEVENLABS_API_BASE at load.
    ...(o.voice === null ? [] : [o.voice ?? createElevenLabsPlugin()]),
    bundles,
  ];
}

interface ProbeHost {
  /** The host's PATH. */
  searchPath: string | null;
  devLogin: { home: string; user: string } | null;
  buildPath: string[];
}

const probeSignIn = (host: ProbeHost) =>
  host.devLogin ? { kind: "login" as const, ...host.devLogin } : { kind: "none" as const };

/**
 * What the setup screen looks for, before any space exists: the harnesses whose sign-in can live
 * on the machine or in a pasted token. Codex and Antigravity are switched on and signed in per
 * space, from their plugin pages, so their check is the plugin's own (`kernel.health`).
 * `bin`: the recipe id whose `POLVO_<ID>_BIN` (or installed CLI) it runs.
 */
const SETUP_PROBES: { bin: string; make(bin: string | null, host: ProbeHost): Harness }[] = [
  {
    bin: "claude",
    make: (bin, host) =>
      createClaudeHarness({
        bin: bin ?? "claude",
        searchPath: host.searchPath ?? undefined,
        auth: fixedClaudeAuth(probeSignIn(host)),
        buildPath: host.buildPath,
      }),
  },
  {
    bin: "cursor",
    make: (bin, host) =>
      createCursorHarness({
        bin: bin ?? "cursor-agent",
        searchPath: host.searchPath ?? undefined,
        auth: fixedCursorAuth(probeSignIn(host)),
        buildPath: host.buildPath,
      }),
  },
];

/**
 * Harnesses for the setup screen's CLI check, which runs before any space exists (so not through
 * `kernel.health`). Built from the harness plugins' own adapters.
 */
export function harnessesForProbe(
  o: ProbeHost & {
    /** The harness CLIs by recipe id (`harnessBins`). Null or left out: the name on the search path. */
    bins: Readonly<Record<string, string | null>>;
  },
): Harness[] {
  return SETUP_PROBES.map((p) => p.make(o.bins[p.bin] ?? null, o));
}

/**
 * How the workspace container installs what each harness plugin runs: the plugin's own pin
 * (`pin.ts`) with the recipe for its kind. Claude Code owns two (`plugin: "claude"`): the CLI,
 * which both transports run, and the ACP adapter its `acp` transport drives it through.
 */
export function harnessRecipes(): HarnessRecipe[] {
  return [
    claudeRecipe(CLAUDE_CLI_PIN),
    npmRecipe(CLAUDE_ACP_PIN),
    cursorRecipe(CURSOR_CLI_PIN),
    npmRecipe(CODEX_PIN),
    antigravityRecipe(ANTIGRAVITY_CLI_PIN, { failure: (kind, message) => new InstallFailure(kind, message) }),
    crabagentRecipe(CRABAGENT_CLI_PIN, { failure: (kind, message) => new InstallFailure(kind, message) }),
    npmRecipe(PI_PIN),
  ];
}

/**
 * Signing a harness CLI in from the app (the workspace container). Claude Code: `setup-token`,
 * read through the plugin's own screen reader and checks; `slot` is the plugin's secret field the
 * token is stored in, the same one a pasted token goes to. Codex (a one-time code typed on
 * OpenAI's page) and Antigravity (a code pasted back from Google's) leave a login file the engine
 * keeps in the space's state folder: no slot. `node`: the node Codex's own CLI runs on.
 */
export function harnessLoginRecipes(
  o: { scriptBin?: string; node?: string } = {},
): { recipe: HarnessLoginRecipe; slot: string | null }[] {
  const claude: HarnessLoginRecipe = {
    id: CLAUDE_PLUGIN_ID,
    name: "Claude Code",
    hosts: SETUP_TOKEN_HOSTS,
    command: ({ bin, home, proxyUrl }) =>
      setupTokenCommand({ bin, home, proxyUrl, ...(o.scriptBin ? { scriptBin: o.scriptBin } : {}) }),
    reader() {
      const screen = createScreen();
      return {
        push(chunk) {
          screen.write(chunk);
          const v = readSetupToken(screen);
          return {
            link: v.link,
            awaitingCode: v.awaitingCode,
            token: v.token,
            failure: v.failure ? SETUP_TOKEN_FAILURES[v.failure] : null,
          };
        },
      };
    },
    checkCode: checkSignInCode,
    keystrokes: codeKeystrokes,
  };
  return [
    { recipe: claude, slot: CLAUDE_TOKEN_SLOT },
    { recipe: codexLoginRecipe({ node: o.node ?? process.execPath }), slot: null },
    { recipe: antigravityLoginRecipe, slot: null },
  ];
}
