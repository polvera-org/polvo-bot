// `GitHubLookup`: what the GitHub screen's settings need to ask GitHub, kept apart from
// `GitHubControl` (github-autofix design §2.1, §2.4). Answerers are typed as logins and saved as
// numeric ids, so a renamed or re-registered login never answers in someone else's place. Check
// commands are only suggested, from the names of the default branch's root `package.json`
// scripts: nothing read from the repository is ever run, and no text of it goes into a command.
import { serviceKey, type SpaceRef } from "@polvo/kernel";
import { githubCheckCommand, type GithubAnswerer } from "@polvo/shared";

import { isGithubError } from "./api.js";
import { GitHubOff } from "./control.js";
import { withApi, type Scope } from "./scope.js";

export interface GitHubLookupService {
  /**
   * Each login as GitHub knows it: its numeric id and the login as GitHub spells it, or null when
   * GitHub has no such user. Keyed by the login as given.
   */
  users(space: SpaceRef, logins: string[]): Promise<Map<string, GithubAnswerer | null>>;
  /** Check commands suggested for a repo, from its default branch. Empty when there is nothing to go on. */
  checkSuggestions(space: SpaceRef, fullName: string): Promise<string[]>;
}

export const GitHubLookup = serviceKey<GitHubLookupService>("github-lookup");

/** The scripts a suggestion may name, in the order the checks run. */
export const SUGGESTED_SCRIPTS = ["build", "lint", "typecheck", "test"] as const;

/**
 * The commands for the root `package.json` (untrusted text): the scripts of `SUGGESTED_SCRIPTS`
 * it has, through the package manager its `packageManager` names (npm otherwise). Only the script
 * names are read; anything unreadable suggests nothing.
 */
export function suggestChecks(packageJson: string | null): string[] {
  if (!packageJson) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(packageJson);
  } catch {
    return []; // ignore: not JSON, so nothing to suggest
  }
  if (!parsed || typeof parsed !== "object") return [];
  const pkg = parsed as { scripts?: unknown; packageManager?: unknown };
  const scripts = pkg.scripts && typeof pkg.scripts === "object" ? (pkg.scripts as Record<string, unknown>) : {};
  const pm = typeof pkg.packageManager === "string" ? pkg.packageManager : "";
  const run = (name: string) =>
    pm.startsWith("pnpm@")
      ? `pnpm ${name}`
      : pm.startsWith("yarn@")
        ? `yarn ${name}`
        : pm.startsWith("bun@")
          ? `bun run ${name}`
          : name === "test"
            ? "npm test"
            : `npm run ${name}`;
  return SUGGESTED_SCRIPTS.filter((name) => typeof scripts[name] === "string")
    .map(run)
    .filter((c) => githubCheckCommand.safeParse(c).success);
}

export function createLookup(scopes: Map<string, Scope>): GitHubLookupService {
  const scope = (space: SpaceRef): Scope => {
    const s = scopes.get(space.id);
    if (!s) throw new GitHubOff();
    return s;
  };
  return {
    async users(space, logins) {
      const s = scope(space);
      const out = new Map<string, GithubAnswerer | null>();
      for (const login of logins) {
        try {
          const u = await withApi(s, (api) => api.userByLogin(login));
          out.set(login, { id: u.id, login: u.login });
        } catch (err) {
          if (!isGithubError(err) || err.kind !== "not_found") throw err;
          out.set(login, null);
        }
      }
      return out;
    },
    async checkSuggestions(space, fullName) {
      const s = scope(space);
      return suggestChecks(await withApi(s, (api) => api.fileText(fullName, "package.json")));
    },
  };
}
