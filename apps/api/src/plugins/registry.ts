// The one place `apps/api` names its first-party plugins (H-06). Everything else the host shows
// about a plugin (abilities, needs, contributions while off, setup guide, market listings, icon)
// comes from the plugin object itself (`plugin.facts`, `manifest.icon`), through the kernel. A
// new plugin is one entry here; `test/kernel-registry.test.ts` fails if another `src` file imports
// a plugin package.
import { bundles } from "@polvo/bundles";
import { claudeRecipe, cursorRecipe } from "@polvo/engine";
import type { HarnessRecipe } from "@polvo/engine";
import type { Harness, Plugin } from "@polvo/kernel";
import {
  CLAUDE_CLI_PIN,
  claudePlugin,
  createClaudeHarness,
  fixedAuth as fixedClaudeAuth,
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
 * The GitHub plugin's process-wide service, for `routes/github.ts` (contract §1). Re-exported here
 * so no other file imports a plugin package.
 */
export {
  GitHubControl,
  GitHubOff,
  NoToken,
  isGithubError,
  missingConnection,
  type GitHubControlService,
  type GithubSeenRepo,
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
  env: Readonly<Record<string, string | undefined>>;
  devLogin: { home: string; user: string } | null;
  buildPath: string[];
}): Harness[] {
  const signIn = o.devLogin ? { kind: "login" as const, ...o.devLogin } : { kind: "none" as const };
  return [
    createClaudeHarness({
      bin: o.env.POLVO_CLAUDE_BIN?.trim() || "claude",
      searchPath: o.env.PATH,
      auth: fixedClaudeAuth(signIn),
      buildPath: o.buildPath,
    }),
    createCursorHarness({
      bin: o.env.POLVO_CURSOR_BIN?.trim() || "cursor-agent",
      searchPath: o.env.PATH,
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
