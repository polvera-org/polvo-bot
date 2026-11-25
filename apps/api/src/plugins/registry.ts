// The one place `apps/api` names its first-party plugins (H-06). Everything else the host shows
// about a plugin (abilities, needs, contributions while off, setup guide, market listings, icon)
// comes from the plugin object itself (`plugin.facts`, `manifest.icon`), through the kernel. A
// new plugin is one entry here; `test/kernel-registry.test.ts` fails if another `src` file imports
// a plugin package.
import { bundles } from "@polvo/bundles";
import { claudeRecipe, cursorRecipe } from "@polvo/engine";
import type { HarnessLoginRecipe, HarnessRecipe } from "@polvo/engine";
import type { Harness, Plugin } from "@polvo/kernel";
import {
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
import {
  CURSOR_CLI_PIN,
  createCursorHarness,
  cursorPlugin,
  fixedAuth as fixedCursorAuth,
} from "@polvo/plugin-cursor";
import { createGithubPlugin } from "@polvo/plugin-github";
import { createResearchPlugin } from "@polvo/plugin-research";
import { slackPlugin } from "@polvo/plugin-slack";

/**
 * The GitHub plugin's process-wide services, for `routes/github.ts` (contract §1). Re-exported here
 * so no other file imports a plugin package.
 */
export {
  GitHubControl,
  GitHubLookup,
  GitHubOff,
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

export interface FirstPartyOverrides {
  /** Replaces Claude Code and Cursor (tests: the kernel's fake harness). */
  harnesses?: Plugin[];
  /** Replaces Slack (tests: one pointed at the plugin's fake). */
  slack?: Plugin;
  /** Replaces Research (tests: one over the plugin's fake clients). */
  research?: Plugin;
}

/** The plugins this host ships, in load order. `bundles` is the core catalog (the market). */
export function firstPartyPlugins(o: FirstPartyOverrides = {}): Plugin[] {
  return [
    ...(o.harnesses ?? [claudePlugin, cursorPlugin]),
    o.slack ?? slackPlugin,
    o.research ?? createResearchPlugin(),
    // GitHub reads POLVO_GITHUB_API_BASE / _GIT_BASE from the host env at load (tests: the fake).
    createGithubPlugin(),
    bundles,
  ];
}

/**
 * Harnesses for the setup screen's CLI check, which runs before any space exists (so not through
 * `kernel.health`). Built from the harness plugins' own adapters.
 */
export function harnessesForProbe(o: {
  /** `POLVO_CLAUDE_BIN` (or the installed CLI). Null: `claude` on the search path. */
  claudeBin: string | null;
  /** `POLVO_CURSOR_BIN` (or the installed CLI). Null: `cursor-agent` on the search path. */
  cursorBin: string | null;
  /** The host's PATH. */
  searchPath: string | null;
  devLogin: { home: string; user: string } | null;
  buildPath: string[];
}): Harness[] {
  const signIn = o.devLogin ? { kind: "login" as const, ...o.devLogin } : { kind: "none" as const };
  const searchPath = o.searchPath ?? undefined;
  return [
    createClaudeHarness({
      bin: o.claudeBin ?? "claude",
      searchPath,
      auth: fixedClaudeAuth(signIn),
      buildPath: o.buildPath,
    }),
    createCursorHarness({
      bin: o.cursorBin ?? "cursor-agent",
      searchPath,
      auth: fixedCursorAuth(signIn),
      buildPath: o.buildPath,
    }),
  ];
}

/**
 * How the workspace container installs each harness plugin's CLI: the plugin's own pin (`pin.ts`)
 * with the engine's recipe for that vendor. The ids are the plugin ids.
 */
export function harnessRecipes(): HarnessRecipe[] {
  return [claudeRecipe(CLAUDE_CLI_PIN), cursorRecipe(CURSOR_CLI_PIN)];
}

/**
 * Signing a harness CLI in from the app (the workspace container): Claude Code's `setup-token`,
 * read through the plugin's own screen reader and checks. `slot` is the plugin's secret field the
 * token is stored in, the same one a pasted token goes to.
 */
export function harnessLoginRecipes(o: { scriptBin?: string } = {}): { recipe: HarnessLoginRecipe; slot: string }[] {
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
  return [{ recipe: claude, slot: CLAUDE_TOKEN_SLOT }];
}
