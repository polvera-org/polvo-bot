// Where GitHub is. Host env only (design §6.8): `POLVO_GITHUB_API_BASE` and `POLVO_GITHUB_GIT_BASE`
// come through the kernel's `HostContext.env`, never from plugin settings, so a settings edit cannot
// redirect the token. The live check and the route tests point them at the fake GitHub.

export interface GithubEnv {
  /** REST API root, no trailing slash. Default `https://api.github.com`. */
  apiBase: string;
  /** Git root for clone URLs (`<gitBase>/<owner>/<repo>.git`), no trailing slash. Default `https://github.com`. */
  gitBase: string;
  /** Hosts the token may be sent to (S-15 for this plugin). */
  allowedHosts: string[];
  /** `POLVO_ISOLATION`: `none` is development mode (design §6.4). */
  isolation: string | null;
}

export const DEFAULT_API_BASE = "https://api.github.com";
export const DEFAULT_GIT_BASE = "https://github.com";

const trimSlash = (s: string) => s.replace(/\/+$/, "");

function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null; // ignore: not a URL, so no host to allow
  }
}

export function githubEnv(
  env: Readonly<Record<string, string | undefined>> = {},
  over: { apiBase?: string; gitBase?: string } = {},
): GithubEnv {
  const apiBase = trimSlash(over.apiBase ?? (env.POLVO_GITHUB_API_BASE?.trim() || DEFAULT_API_BASE));
  const gitBase = trimSlash(over.gitBase ?? (env.POLVO_GITHUB_GIT_BASE?.trim() || DEFAULT_GIT_BASE));
  const hosts = new Set(["api.github.com", "github.com"]);
  for (const h of [hostOf(apiBase), hostOf(gitBase)]) if (h) hosts.add(h);
  return {
    apiBase,
    gitBase,
    allowedHosts: [...hosts],
    isolation: env.POLVO_ISOLATION?.trim() || null,
  };
}

/** The clone URL of a repo under the git base. */
export const cloneUrlOf = (env: GithubEnv, fullName: string): string =>
  `${env.gitBase}/${fullName}.git`;
