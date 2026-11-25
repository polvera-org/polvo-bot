// How a run is signed in. Two ways, chosen by what the host passes:
//
// token  On the homelab. A token from `claude setup-token` (or an Anthropic API key) is stored
//        as the plugin's secret and put in the child env as CLAUDE_CODE_OAUTH_TOKEN (or
//        ANTHROPIC_API_KEY). HOME stays the space's harness HOME. Verified on 2.1.322: with an
//        empty HOME and the variable set, `claude auth status` reports `oauth_token`.
// login  In development (POLVO_ISOLATION=none). The current user's own Claude Code login: on
//        macOS it lives in the login keychain and ~/.claude.json, so the child needs the user's
//        real HOME and USER. Verified on 2.1.322: with an env built from nothing plus HOME and
//        USER the CLI is signed in; without USER, or with another HOME, it is not. Nothing else
//        of the user's environment is passed.
export const TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN";
export const API_KEY_ENV = "ANTHROPIC_API_KEY";

export type ClaudeAuth =
  | { kind: "token"; value: string }
  | { kind: "login"; home: string; user: string }
  | { kind: "none" };

/**
 * How the harness gets a run's sign-in: lent to `fn` for the length of the call, never returned.
 * A stored token lives only inside `ctx.secrets.use`, whose guard refuses a callback result that
 * carries it; so the work that needs the token (spawning the child, building the proxy grant,
 * probing the CLI) runs inside `fn`, and only its token-free result comes back.
 */
export type AuthLender = <T>(fn: (auth: ClaudeAuth) => Promise<T>) => Promise<T>;

/** A lender of a fixed sign-in: a development login, none, or a token in tests. */
export const fixedAuth =
  (auth: ClaudeAuth): AuthLender =>
  (fn) =>
    fn(auth);

/**
 * An Anthropic API key (`sk-ant-api…`), as opposed to a subscription token from
 * `claude setup-token` (`sk-ant-oat01-…`) or a login. An API key is billed per token.
 */
export const isApiKeyAuth = (auth: ClaudeAuth): boolean =>
  auth.kind === "token" && auth.value.startsWith("sk-ant-api");

export const hasTokenEnv = (env: Record<string, string>): boolean =>
  Boolean(env[TOKEN_ENV] || env[API_KEY_ENV]);

/** The variables `auth` adds to the child env. Only HOME, USER, LOGNAME or one credential. */
export function authEnv(auth: ClaudeAuth): Record<string, string> {
  switch (auth.kind) {
    case "token":
      return auth.value.startsWith("sk-ant-api")
        ? { [API_KEY_ENV]: auth.value }
        : { [TOKEN_ENV]: auth.value };
    case "login":
      return { HOME: auth.home, USER: auth.user, LOGNAME: auth.user };
    case "none":
      return {};
  }
}

/** The Anthropic API the model proxy forwards to. */
export const ANTHROPIC_API_BASE = "https://api.anthropic.com";
/** The only routes a run needs (design §6.3). */
export const CLAUDE_PROXY_ROUTES = ["POST /v1/messages", "POST /v1/messages/count_tokens"];
/** Sent with an OAuth token (what the CLI itself sends with CLAUDE_CODE_OAUTH_TOKEN). */
export const OAUTH_BETA = "oauth-2025-04-20";

/**
 * S-01: the headers the engine's model proxy adds host-side. An API key (`sk-ant-api…`) goes as
 * `x-api-key`; anything else stored as a token (`sk-ant-oat01-…` from `claude setup-token`) as an
 * OAuth bearer with its beta header. A keychain login cannot be proxied: null.
 */
export function upstreamAuthOf(auth: ClaudeAuth): {
  baseUrl: string;
  headers: Record<string, string>;
  routes: string[];
} | null {
  if (auth.kind !== "token" || !auth.value) return null;
  const headers: Record<string, string> = auth.value.startsWith("sk-ant-api")
    ? { "x-api-key": auth.value }
    : { authorization: `Bearer ${auth.value}`, "anthropic-beta": OAUTH_BETA };
  return { baseUrl: ANTHROPIC_API_BASE, headers, routes: [...CLAUDE_PROXY_ROUTES] };
}

/**
 * The child env for a run whose model traffic goes through the proxy: its URL and the per-run
 * token, never the real credential. Nonessential traffic (telemetry, update checks) is off, and
 * loopback skips the egress proxy.
 */
export function proxyEnv(proxy: { url: string; token: string }): Record<string, string> {
  return {
    ANTHROPIC_BASE_URL: proxy.url,
    ANTHROPIC_AUTH_TOKEN: proxy.token,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };
}

export const NOT_SIGNED_IN =
  "Claude Code is not signed in. Sign in with your Claude account on the Claude Code plugin page, or paste a token from `claude setup-token` there.";
