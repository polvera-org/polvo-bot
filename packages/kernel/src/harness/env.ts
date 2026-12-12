// Harness child env: built from nothing, explicit additions only. `process.env` is never read
// here and never spread anywhere near a child (HAR-2, architecture 7.4 wall 1).
// Ported from cib:apps/agentd/src/harness/env.ts.
import { dirname } from "node:path";

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PROTOCOLS = ["file", "http", "https", "ssh", "git", "ext"];

// Command-scope git config beats repository config. Transports and hooks are dead inside the harness.
const GIT_CONFIG: [string, string][] = [
  ["protocol.allow", "never"],
  ...PROTOCOLS.map((p): [string, string] => [`protocol.${p}.allow`, "never"]),
  ["core.hooksPath", "/dev/null"],
];

/** Root-owned, in the image (agent's computer design 3.3, 4.2, 6). */
export const AGENT_BIN_DIR = "/opt/polvo/agent/bin";

/**
 * The `agent-browser` socket dir of one run (#373): what the shim (deploy/agent/bin/agent-browser)
 * and the installer's wrapper make from the run user's uid and `POLVO_RUN_ID`. Short, on the
 * shared /tmp: the socket inside it must stay under the 103-byte Unix socket limit. The engine
 * closes the browser in it and removes it when the run ends (`closeRunBrowser`).
 */
export const browserSocketDir = (uid: number, runId: string): string => `/tmp/ab-${uid}-${runId}`;
const AGENT_HOOKS_DIR = "/opt/polvo/agent/hooks";
const AGENT_CREDENTIAL_HELPER = "/opt/polvo/agent/libexec/git-credential-polvo";
/** pnpm's release-age delay, in minutes (spike 4, G6). Hygiene, not a boundary. */
const MINIMUM_RELEASE_AGE_MIN = "1440";

/**
 * A computer run's git settings (design 3.4). Command scope, so they beat the run's own
 * `~/.gitconfig`, which is read again. Only https leaves; an ssh URL is rewritten to https.
 */
function computerGitConfig(c: ComputerEnvOptions): [string, string][] {
  const config: [string, string][] = [
    ["protocol.allow", "never"],
    ["protocol.https.allow", "always"],
    ["core.hooksPath", AGENT_HOOKS_DIR],
    ["url.https://github.com/.insteadOf", "git@github.com:"],
    ["url.https://github.com/.insteadOf", "ssh://git@github.com/"],
    ["push.default", "upstream"],
  ];
  if (c.gitUser) config.push(["user.name", c.gitUser.name], ["user.email", c.gitUser.email]);
  if (c.broker) {
    // https://github.com/ is rewritten to the loopback git proxy. The helper then answers only
    // for that loopback host, with the broker token, never the GitHub token. http is allowed so
    // git can reach the proxy; the egress proxy still decides which other hosts a run can open.
    const origin = new URL(c.broker.url).origin;
    config.push(
      ["protocol.http.allow", "always"],
      [`url.${origin}/git/github.com/.insteadOf`, "https://github.com/"],
      ["credential.helper", ""],
      ["credential.helper", AGENT_CREDENTIAL_HELPER],
      ["credential.useHttpPath", "true"],
    );
  }
  return config;
}

/** Tool homes under HOME (design 3.2), in PATH order after the system folders. */
function toolHomes(home: string) {
  return {
    vars: {
      npm_config_prefix: `${home}/.local`,
      PNPM_HOME: `${home}/.local/share/pnpm`,
      PIPX_HOME: `${home}/.local/share/pipx`,
      PIPX_BIN_DIR: `${home}/.local/bin`,
      UV_TOOL_DIR: `${home}/.local/share/uv/tools`,
      UV_TOOL_BIN_DIR: `${home}/.local/bin`,
      MISE_DATA_DIR: `${home}/.local/share/mise`,
      CARGO_HOME: `${home}/.cargo`,
      RUSTUP_HOME: `${home}/.rustup`,
      GOPATH: `${home}/go`,
    },
    path: [
      `${home}/.local/bin`,
      `${home}/.local/share/pnpm`,
      `${home}/.cargo/bin`,
      `${home}/go/bin`,
      `${home}/.local/share/mise/shims`,
    ],
  };
}

/**
 * A computer run's additions (agent's computer design 3). Set only for a run whose
 * `RunRequest.computer?.box` is true; a standard or untrusted run never gets them.
 */
export interface ComputerEnvOptions {
  /** `user.name` and `user.email` for commits. Absent: git's own lookup (the agent's .gitconfig). */
  gitUser?: { name: string; email: string } | null;
  /**
   * The credential broker (design 4.2). Only with the run's `credential` grant. The env carries
   * the URL and the path of the run's token file, never a GitHub token.
   */
  broker?: { url: string; tokenFile: string } | null;
}

export interface HarnessEnvOptions {
  /** The space's harness HOME (architecture 6.5). */
  home: string;
  /**
   * TMPDIR: a folder only the run user can write (users isolation: the run's own, under its run
   * folder). Unset: the child's tools use the shared /tmp.
   */
  tmpdir?: string;
  /** Default: the directory of the running node binary, then `/usr/local/bin:/usr/bin:/bin`. */
  path?: string;
  /** Sets USER and LOGNAME. Identity only: the macOS keychain login lookup fails without it. */
  user?: string;
  /** The egress proxy, with the run token in the URL. Sets HTTPS_PROXY and HTTP_PROXY in both cases. */
  proxyUrl?: string;
  /** Hosts that bypass the proxy. Default: loopback, where the MCP proxy listens. */
  noProxy?: string[];
  /**
   * A computer run (design 3): git over https with the agent's hooks and the broker's helper, the
   * run's own ~/.gitconfig read again, `/opt/polvo/agent/bin` first on PATH and the tool homes
   * after the system folders, tool-home and broker variables. Needs `proxyUrl`. Absent: today's env.
   */
  computer?: ComputerEnvOptions | null;
  /** Explicit additions by name. A name the builder sets itself is refused, PATH included. */
  extra?: Record<string, string>;
}

/** The complete env of a harness child. The engine puts the result in `RunRequest.env`. */
export function buildHarnessEnv(o: HarnessEnvOptions): Record<string, string> {
  if (!o.home) throw new Error("harness env: home is required");
  const computer = o.computer ?? null;
  if (computer && !o.proxyUrl) throw new Error("harness env: a computer run needs proxyUrl");
  const gitConfig = computer ? computerGitConfig(computer) : GIT_CONFIG;
  const basePath = o.path ?? `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`;
  const homes = computer ? toolHomes(o.home) : null;

  const env: Record<string, string> = {
    // Computer: the agent's shim folder first, the system next, tool homes last, so nothing an
    // agent installs can shadow git, gh, node or pnpm for the next run (design 3.3).
    PATH: homes ? [AGENT_BIN_DIR, basePath, ...homes.path].join(":") : basePath,
    HOME: o.home,
    LANG: "C.UTF-8",
    TERM: "dumb",
    CI: "1",
    NO_COLOR: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "/bin/false",
    GIT_SSH_COMMAND: "/bin/false",
    GIT_CONFIG_COUNT: String(gitConfig.length),
    // Node keeps a compile cache in $TMPDIR/node-compile-cache/<version>-<uid>/ when a tool turns
    // it on (pnpm does). Whoever made that folder first decides what other uids' node load as code
    // cache (dev-harness review M2), so a run never reads or writes one.
    NODE_DISABLE_COMPILE_CACHE: "1",
  };
  // A computer run reads its own ~/.gitconfig again (design 3.4); the system file stays off.
  if (computer) delete env.GIT_CONFIG_GLOBAL;
  if (o.tmpdir) env.TMPDIR = o.tmpdir;
  gitConfig.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });

  if (o.user) {
    env.USER = o.user;
    env.LOGNAME = o.user;
  }
  if (o.proxyUrl) Object.assign(env, proxyVars(o.proxyUrl, o.noProxy, computer !== null));
  if (computer && homes) Object.assign(env, computerVars(computer, homes.vars));
  addExtra(env, o.extra);
  return env;
}

/**
 * The proxy variables, both cases. A computer run's default leaves out ::1: the broker and the
 * model proxy listen on 127.0.0.1.
 */
function proxyVars(
  proxyUrl: string,
  noProxyList: string[] | undefined,
  computer: boolean,
): Record<string, string> {
  const noProxy = (
    noProxyList ?? (computer ? ["127.0.0.1", "localhost"] : ["127.0.0.1", "localhost", "::1"])
  ).join(",");
  return {
    HTTPS_PROXY: proxyUrl,
    HTTP_PROXY: proxyUrl,
    https_proxy: proxyUrl,
    http_proxy: proxyUrl,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
}

/** A computer run's tool homes, release-age delay and broker variables (design 3.3, 4.2, G6). */
function computerVars(
  computer: ComputerEnvOptions,
  homeVars: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {
    ...homeVars,
    npm_config_minimum_release_age: MINIMUM_RELEASE_AGE_MIN,
  };
  if (computer.broker) {
    if (!computer.broker.url || !computer.broker.tokenFile.startsWith("/"))
      throw new Error("harness env: the broker needs a URL and an absolute token file path");
    out.POLVO_BROKER_URL = computer.broker.url;
    out.POLVO_BROKER_TOKEN_FILE = computer.broker.tokenFile;
  }
  return out;
}

/** Explicit additions: valid names, none the builder set, strings only. */
function addExtra(env: Record<string, string>, extra: Record<string, string> | undefined): void {
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (!NAME_RE.test(name)) throw new Error(`harness env: invalid name "${name}"`);
    if (name in env || name.startsWith("GIT_CONFIG_"))
      throw new Error(`harness env: "${name}" is set by the builder and cannot be overridden`);
    if (typeof value !== "string") throw new Error(`harness env: "${name}" must be a string`);
    env[name] = value;
  }
}
