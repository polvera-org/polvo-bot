// Token shapes, sensitive key names and sensitive paths. Ported from `cib:packages/redact/src/redact.ts`
// and widened. A shape either masks its whole match or only its named group `s` (the secret part,
// so "Authorization: Bearer [redacted]" keeps its label).

export const REDACTED = "[redacted]";

/** Every shape is global and has the `d` flag so the engine can read match indices. */
export const SHAPES: readonly RegExp[] = [
  // PEM private keys, also a truncated one with no END line.
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/dg,
  // Authorization headers, in text, JSON or curl form.
  /authorization["']?\s*[:=]\s*["']?(?:(?:Bearer|Basic|Token)\s+)?(?<s>[^\s"',]+)/dgi,
  /\bBearer\s+(?<s>[A-Za-z0-9._~+/=-]{16,})/dg,
  // Credentials inside a URL: scheme://user:password@host
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:(?<s>[^\s/@]+)@/dgi,
  // key = value pairs whose key names a secret.
  /\b(?:password|passwd|secret|client[_-]?secret|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token)["']?\s*[:=]\s*["']?(?<s>[^\s"',;]{6,})/dgi,
  // Vendor token shapes.
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/dg,
  /\bxapp-[A-Za-z0-9-]{10,}/dg,
  /\bsk-[A-Za-z0-9_-]{16,}/dg,
  /\bsk_(?:live|test)_[A-Za-z0-9]{16,}/dg,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/dg,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/dg,
  /\bglpat-[A-Za-z0-9_-]{20,}/dg,
  /\bAKIA[0-9A-Z]{16}\b/dg,
  /\bAIza[0-9A-Za-z_-]{35}/dg,
  /\bhf_[A-Za-z0-9]{30,}/dg,
  /\bnpm_[A-Za-z0-9]{36}/dg,
  // JWTs.
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/dg,
];

/**
 * JSON keys whose string value is masked whatever it looks like. Compared after lower-casing and
 * removing `_` and `-`, so `api_key`, `apiKey` and `API-KEY` are one name.
 */
export const SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  "password",
  "passwd",
  "passphrase",
  "secret",
  "clientsecret",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "bottoken",
  "apptoken",
  "apikey",
  "authorization",
  "proxyauthorization",
  "privatekey",
  "cookie",
  "setcookie",
]);

export const isSensitiveKey = (key: string): boolean =>
  SENSITIVE_KEYS.has(key.toLowerCase().replace(/[_-]/g, ""));

const SENSITIVE_BASENAME: readonly RegExp[] = [
  /^\.env/,
  /\.pem$/,
  /\.key$/,
  /\.p12$/,
  /\.pfx$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$/,
  /^\.netrc$/,
  /^\.npmrc$/,
  /^\.pgpass$/,
  /^\.git-credentials$/,
  // Not `credentials.ts`: source files are not secrets.
  /^credentials(?:\.(?:json|ya?ml|ini|toml|txt|csv))?$/,
  /^service[-_]?account.*\.json$/,
];
const SENSITIVE_DIR = new Set([".ssh", ".gnupg", ".aws"]);

/** True for files whose content is never shown in a diff or committed (SAFE-5). Path only. */
export function isSensitivePath(path: string): boolean {
  const parts = String(path).replaceAll("\\", "/").split("/").filter(Boolean);
  const name = parts.at(-1) ?? "";
  if (parts.slice(0, -1).some((p) => SENSITIVE_DIR.has(p))) return true;
  return SENSITIVE_BASENAME.some((re) => re.test(name));
}
