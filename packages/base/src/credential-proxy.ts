// The credential proxy's provider table (#330, #391): which saved keys a run may use through the
// host-side proxy without ever holding them, the hosts and routes each provider allows, and the env
// names a run sees. Isomorphic and pure, so the engine, the API, shared schemas and the web screen
// read the one table.

export const CREDENTIAL_PROXY_PROVIDERS = ["openrouter", "openai"] as const;
export type CredentialProxyProvider = (typeof CREDENTIAL_PROXY_PROVIDERS)[number];

/** Per-key limits when a key's settings name none, and the most a key's settings may ask for. */
export const CREDENTIAL_PROXY_DEFAULTS = Object.freeze({
  maxRequestsPerRun: 200,
  maxRequestsPerRunCeiling: 2000,
  maxRequestsPerMinute: 60,
  maxRequestsPerMinuteCeiling: 600,
  maxConcurrentPerRun: 8,
  /** $1,000. There is no spend cap unless a key's settings set one. */
  maxRunSpendMicrousdCeiling: 1_000_000_000,
});

/** What starts the per-run token a run's `apiKeyVar` holds: `polvo-cred-<64 hex>`, never a key. */
export const CREDENTIAL_PROXY_TOKEN_PREFIX = "polvo-cred-";
/** The whole token, nothing before or after it. A harness that keeps it and nothing else uses it. */
export const CREDENTIAL_PROXY_TOKEN_PATTERN = /^polvo-cred-[0-9a-f]{64}$/;

/** Whether `value` is exactly a credential proxy token (lower-case hex, no space, nothing more). */
export function isCredentialProxyToken(value: unknown): boolean {
  return typeof value === "string" && CREDENTIAL_PROXY_TOKEN_PATTERN.test(value);
}

/**
 * Stored credential types whose secret is one header value. A user name and password (`basic`), an
 * SSH key and any other shape are never proxied.
 */
export const PROXYABLE_CREDENTIAL_TYPES = ["api_key", "bearer", "token"] as const;

export interface CredentialProxySpec {
  readonly label: string;
  /** Hosts the key may be sent to: names, or `*.` patterns covering subdomains only. */
  readonly hosts: readonly string[];
  /** Put before the run's path: `/cred/<grant>/v1/x` goes to `https://<host><prefix>/v1/x`. */
  readonly upstreamPrefix: string;
  /** `bearer`: `Authorization: Bearer <secret>`. */
  readonly authHeader: "bearer";
  /** Env names a run gets set to the proxy's base URL (`http://127.0.0.1:<port>/cred/<grant>/v1`). */
  readonly baseUrlVars: readonly string[];
  /** Env name a run gets set to its per-run proxy token, never the key. */
  readonly apiKeyVar: string;
  /**
   * `METHOD /path` routes allowed when a key's settings list none; a trailing `/*` is a prefix, after
   * at least `PROXY_ROUTE_WILDCARD_MIN_SEGMENTS` segments.
   */
  readonly defaultRoutes: readonly string[];
  /** Paths that manage the account (keys, credit, members). Never forwarded, whatever a key allows. */
  readonly blockedPathPrefixes: readonly string[];
  /** The provider's answers carry their cost (`usage.cost`), so spend can be metered exactly. */
  readonly parseUsage: boolean;
  /** One line for an agent's prompt on how its code picks the base URL up. */
  readonly promptSdkNote: string;
}

const spec = (s: CredentialProxySpec): CredentialProxySpec =>
  Object.freeze({
    ...s,
    hosts: Object.freeze([...s.hosts]),
    baseUrlVars: Object.freeze([...s.baseUrlVars]),
    defaultRoutes: Object.freeze([...s.defaultRoutes]),
    blockedPathPrefixes: Object.freeze([...s.blockedPathPrefixes]),
  });

export const CREDENTIAL_PROXY_SPECS: Readonly<
  Record<CredentialProxyProvider, CredentialProxySpec>
> = Object.freeze({
  openrouter: spec({
    label: "OpenRouter",
    hosts: ["openrouter.ai", "*.openrouter.ai"],
    upstreamPrefix: "/api",
    authHeader: "bearer",
    baseUrlVars: ["OPENROUTER_BASE_URL", "OPENROUTER_API_BASE"],
    apiKeyVar: "OPENROUTER_API_KEY",
    defaultRoutes: [
      "POST /v1/chat/completions",
      "POST /v1/responses",
      "POST /v1/embeddings",
      "GET /v1/models",
    ],
    blockedPathPrefixes: [
      "/v1/keys",
      "/v1/credits",
      "/v1/auth",
      "/v1/key",
      "/v1/organization",
      "/v1/activity",
      "/v1/guardrails",
      "/v1/workspaces",
      "/api/v1/keys",
      "/api/v1/credits",
      "/api/v1/auth",
      "/api/v1/key",
      "/api/v1/organization",
      "/api/v1/activity",
      "/api/v1/guardrails",
      "/api/v1/workspaces",
    ],
    parseUsage: true,
    promptSdkNote:
      "pass base URL in code for OpenAI SDK, `@openrouter/sdk`, and `@openrouter/ai-sdk-provider`",
  }),
  openai: spec({
    label: "OpenAI",
    hosts: ["api.openai.com"],
    upstreamPrefix: "",
    authHeader: "bearer",
    baseUrlVars: ["OPENAI_BASE_URL", "OPENAI_API_BASE"],
    apiKeyVar: "OPENAI_API_KEY",
    defaultRoutes: [
      "POST /v1/chat/completions",
      "POST /v1/responses",
      "POST /v1/embeddings",
      "GET /v1/models",
      "POST /v1/images/generations",
      "POST /v1/audio/speech",
      "POST /v1/audio/transcriptions",
    ],
    blockedPathPrefixes: [
      "/v1/organization",
      "/v1/projects",
      "/v1/admin",
      "/v1/api_keys",
      "/v1/users",
      "/v1/invites",
      "/v1/files",
      "/v1/fine_tuning",
      "/dashboard",
    ],
    parseUsage: false,
    promptSdkNote: "auto-read by OpenAI SDKs, `@ai-sdk/openai`, LangChain, and LiteLLM",
  }),
});

const hostOf = (raw: string) => raw.trim().toLowerCase().replace(/\.$/, "");
const isWildcard = (h: string) => h.startsWith("*.");

/** The first host of `allowedHosts` that is a name, not a `*.` pattern, lower-cased. */
export function primaryConcreteHost(allowedHosts: readonly string[]): string | null {
  for (const raw of allowedHosts) {
    const h = hostOf(raw);
    if (h && !isWildcard(h)) return h;
  }
  return null;
}

/** A key's host pattern lies inside a provider's hosts: a name they cover, or a narrower `*.`. */
function withinProvider(pattern: string, hosts: readonly string[]): boolean {
  if (isWildcard(pattern)) {
    const base = pattern.slice(2);
    return hosts.some((p) => isWildcard(p) && (base === p.slice(2) || base.endsWith(p.slice(1))));
  }
  return hosts.some((p) => (isWildcard(p) ? pattern.endsWith(p.slice(1)) : p === pattern));
}

/** The stored type a credential's wire name stands for: the API shows a `token` as `oauth`. */
const storedType = (type: string) => (type === "oauth" ? "token" : type);

/**
 * The provider a saved key can be proxied to, or null. Only a key that belongs to no plugin, whose
 * secret is one header value, and whose every allowed host (with at least one plain name) lies inside
 * one provider's hosts.
 */
export function matchCredentialProxyProvider(c: {
  pluginId: string | null;
  type: string;
  allowedHosts: readonly string[] | null;
}): CredentialProxyProvider | null {
  if (c.pluginId !== null) return null;
  if (!(PROXYABLE_CREDENTIAL_TYPES as readonly string[]).includes(storedType(c.type))) return null;
  if (!c.allowedHosts || primaryConcreteHost(c.allowedHosts) === null) return null;
  const patterns = c.allowedHosts.map(hostOf).filter(Boolean);
  for (const provider of CREDENTIAL_PROXY_PROVIDERS) {
    const { hosts } = CREDENTIAL_PROXY_SPECS[provider];
    if (patterns.every((p) => withinProvider(p, hosts))) return provider;
  }
  return null;
}

/**
 * `pathname` manages the provider account. Case-insensitive, doubled slashes ignored, whole segments:
 * `/v1/keys` and `/v1/keys/x` are blocked, `/v1/keystore` is not.
 */
export function isBlockedManagementPath(
  provider: CredentialProxyProvider,
  pathname: string,
): boolean {
  const path = pathname.toLowerCase().replace(/\/{2,}/g, "/");
  return CREDENTIAL_PROXY_SPECS[provider].blockedPathPrefixes.some((raw) => {
    const prefix = raw.toLowerCase();
    return path === prefix || path.startsWith(`${prefix}/`);
  });
}

/** A path the proxy can forward as written: `/` and plain segments, no `.`/`..`, no escapes. */
const PLAIN_PATH = /^(\/[A-Za-z0-9._~-]+)+$/;
const isPlainPath = (path: string) =>
  PLAIN_PATH.test(path) && !path.split("/").some((s) => s === "." || s === "..");

/**
 * Segments a `/*` route must name before the `*`: `/v1/models/*` works, `/v1/*` and `/*` match
 * nothing, since they would cover account paths the block list does not name.
 */
export const PROXY_ROUTE_WILDCARD_MIN_SEGMENTS = 2;

/**
 * A run may send `method pathname` through a key of `provider`. Blocked management paths never
 * pass; then `allowedRoutes` (the key's own list) or the provider's defaults: `METHOD /path` exactly,
 * or `METHOD /prefix/*` for anything below a prefix of two segments or more. Methods ignore case;
 * paths do not.
 */
export function isProxyRouteAllowed(
  provider: CredentialProxyProvider,
  method: string,
  pathname: string,
  allowedRoutes?: readonly string[],
): boolean {
  if (!isPlainPath(pathname) || isBlockedManagementPath(provider, pathname)) return false;
  const verb = method.toUpperCase();
  return (allowedRoutes ?? CREDENTIAL_PROXY_SPECS[provider].defaultRoutes).some((route) => {
    const space = route.indexOf(" ");
    if (space <= 0 || route.slice(0, space).toUpperCase() !== verb) return false;
    const path = route.slice(space + 1).trim();
    if (path.endsWith("/*")) {
      const prefix = path.slice(0, -1);
      if (prefix.split("/").filter(Boolean).length < PROXY_ROUTE_WILDCARD_MIN_SEGMENTS)
        return false;
      return pathname.startsWith(prefix) && pathname.length > prefix.length;
    }
    return path === pathname;
  });
}
