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
  /** Explicit additions by name. A name the builder sets itself is refused, PATH included. */
  extra?: Record<string, string>;
}

/** The complete env of a harness child. The engine puts the result in `RunRequest.env`. */
export function buildHarnessEnv(o: HarnessEnvOptions): Record<string, string> {
  if (!o.home) throw new Error("harness env: home is required");

  const env: Record<string, string> = {
    PATH: o.path ?? `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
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
    GIT_CONFIG_COUNT: String(GIT_CONFIG.length),
    // Node keeps a compile cache in $TMPDIR/node-compile-cache/<version>-<uid>/ when a tool turns
    // it on (pnpm does). Whoever made that folder first decides what other uids' node load as code
    // cache (dev-harness review M2), so a run never reads or writes one.
    NODE_DISABLE_COMPILE_CACHE: "1",
  };
  if (o.tmpdir) env.TMPDIR = o.tmpdir;
  GIT_CONFIG.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });

  if (o.user) {
    env.USER = o.user;
    env.LOGNAME = o.user;
  }
  if (o.proxyUrl) {
    const noProxy = (o.noProxy ?? ["127.0.0.1", "localhost", "::1"]).join(",");
    Object.assign(env, {
      HTTPS_PROXY: o.proxyUrl,
      HTTP_PROXY: o.proxyUrl,
      https_proxy: o.proxyUrl,
      http_proxy: o.proxyUrl,
      NO_PROXY: noProxy,
      no_proxy: noProxy,
    });
  }
  for (const [name, value] of Object.entries(o.extra ?? {})) {
    if (!NAME_RE.test(name)) throw new Error(`harness env: invalid name "${name}"`);
    if (name in env || name.startsWith("GIT_CONFIG_"))
      throw new Error(`harness env: "${name}" is set by the builder and cannot be overridden`);
    if (typeof value !== "string") throw new Error(`harness env: "${name}" must be a string`);
    env[name] = value;
  }
  return env;
}
