// Session actions: what a GitHub folder is, and a refused clone in the owner's words. Pure.
import type { Workspace } from "@polvo/db";

/** The GitHub plugin's token slot: what a github.com folder clones, fetches and pushes with. */
export const GITHUB_PLUGIN_ID = "github";
export const GITHUB_TOKEN_SLOT = "token";

/** A clone URL on GitHub (or on the configured fake in tests). */
export function isGithubUrl(url: string, gitBase?: string | null): boolean {
  if (
    gitBase &&
    (url === gitBase || url.startsWith(gitBase.endsWith("/") ? gitBase : `${gitBase}/`))
  )
    return true;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.toLowerCase() === "github.com";
  } catch {
    // ignore: not a URL, so not GitHub
    return false;
  }
}

/** "owner/repo" of a GitHub clone URL (or of the configured fake's), for messages. */
function repoNameOf(url: string, gitBase?: string | null): string {
  const base = gitBase?.replace(/\/+$/, "");
  const rest =
    base && url.startsWith(`${base}/`)
      ? url.slice(base.length + 1)
      : url.replace(/^[a-z]+:\/\/[^/]+\//i, "");
  return rest.replace(/\/+$/, "").replace(/\.git$/, "") || url;
}

/**
 * A clone that GitHub refused, in the owner's words: what to do, not git's output. Anything
 * else keeps git's (redacted) words.
 */
export function cloneProblem(
  workspace: Pick<Workspace, "cloneUrl" | "cloneCredentialId" | "sourceKind">,
  detail: string,
  gitBase?: string | null,
): string {
  const url = workspace.cloneUrl;
  if (workspace.sourceKind !== "clone" || !url || !isGithubUrl(url, gitBase)) return detail;
  const refused =
    /authentication|could not read username|not found|403|401|terminal prompts disabled|repository .* does not exist/i;
  if (!refused.test(detail)) return detail;
  const repo = repoNameOf(url, gitBase);
  return workspace.cloneCredentialId
    ? `Your GitHub token can't read ${repo}. In GitHub, give the token access to this repository (Contents: read and write), then try again.`
    : `polvo can't read ${repo}: it is private or does not exist. To copy a private repository, connect GitHub first (Settings › GitHub), then add the folder again.`;
}
