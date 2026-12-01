// Conversions between the kernel's `SecretValue`, the stored bag, and what other code needs: git
// auth for host actions, literal strings for the redactor, and short hints for the UI.
import type { SecretValue } from "@polvo/kernel";
import type { GitAuth } from "@polvo/workspaces";

import type { SecretBag } from "./crypto.js";
import { CredentialTypeError } from "./errors.js";

/** The credential types a `SecretValue` can have (the kernel's `CredentialType`). */
export type SecretType = SecretValue["type"];

export function bagOf(secret: SecretValue): SecretBag {
  switch (secret.type) {
    case "api_key":
    case "bearer":
    case "token":
      return { value: secret.value };
    case "basic":
      return { username: secret.username, password: secret.password };
    case "ssh_key":
      return { privateKey: secret.privateKey };
  }
}

/** The stored row type plus its bag, as a `SecretValue`. Rows of other types throw. */
export function secretOf(type: string, bag: SecretBag): SecretValue {
  switch (type) {
    case "api_key":
    case "bearer":
    case "token":
      if (bag.value === undefined) break;
      return { type, value: bag.value };
    case "basic":
      if (bag.username === undefined || bag.password === undefined) break;
      return { type, username: bag.username, password: bag.password };
    case "ssh_key":
      if (bag.privateKey === undefined) break;
      return { type, privateKey: bag.privateKey };
    default:
      throw new CredentialTypeError(`a "${type}" credential cannot be used here`);
  }
  throw new CredentialTypeError(`the "${type}" credential has no secret stored`);
}

/**
 * Git auth for a host action (clone, fetch, push). `ssh_key` gives a key, with `knownHosts` from the
 * credential's config when present. Token-like types give an HTTPS token with `config.username`
 * (default `x-access-token`, which GitHub accepts). `basic` gives its user name and password.
 */
export function gitAuthOf(secret: SecretValue, config: Readonly<Record<string, unknown>>): GitAuth {
  switch (secret.type) {
    case "ssh_key": {
      const knownHosts = typeof config.knownHosts === "string" ? config.knownHosts : undefined;
      return {
        kind: "ssh_key",
        privateKey: secret.privateKey,
        ...(knownHosts ? { knownHosts } : {}),
      };
    }
    case "basic":
      return { kind: "token", username: secret.username, token: secret.password };
    default: {
      const username =
        typeof config.username === "string" && config.username ? config.username : "x-access-token";
      return { kind: "token", username, token: secret.value };
    }
  }
}

/**
 * The literal strings the redactor must mask for this secret: the value, the password, the private
 * key, and each long line of the key (a log line may hold one line of a key without its armour).
 * User names are not secrets and are not listed.
 */
export function secretStrings(bag: SecretBag): string[] {
  const out: string[] = [];
  for (const v of [bag.value, bag.password, bag.passphrase]) if (v) out.push(v);
  if (bag.privateKey) {
    out.push(bag.privateKey);
    for (const line of bag.privateKey.split(/\r?\n/)) {
      const t = line.trim();
      if (t.length >= 16 && !t.startsWith("-----")) out.push(t);
    }
  }
  return out;
}

// ── Hints ──────────────────────────────────────────────────────────────────
// Ported from `ref-a:apps/api/src/services/credentials/hints.ts`: enough of a long machine secret
// for a person to tell two keys apart (`sk-or-v1-…9f2c`). Only `value` is hinted; passwords and
// private keys never are.

export const MIN_HINTED_LENGTH = 20;
const SUFFIX_LENGTH = 4;
const MIN_REST_LENGTH = 16;
const ELLIPSIS = "…";

/** Published, non-secret vendor key prefixes. Add entries here; never a pattern. */
export const KNOWN_PREFIXES = [
  "sk-or-v1-",
  "sk-ant-api03-",
  "sk-ant-oat01-",
  "sk-ant-",
  "sk-proj-",
  "sk-",
  "sk_live_",
  "sk_test_",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "github_pat_",
  "glpat-",
  "xoxb-",
  "xoxp-",
  "xapp-",
  "AIza",
  "hf_",
  "npm_",
  "key_",
] as const;
const PREFIXES_LONGEST_FIRST = [...KNOWN_PREFIXES].sort((a, b) => b.length - a.length);

export function hintFor(value: string): string | undefined {
  const chars = Array.from(value);
  if (chars.length < MIN_HINTED_LENGTH) return undefined;
  const suffix = chars.slice(-SUFFIX_LENGTH).join("");
  const prefix = PREFIXES_LONGEST_FIRST.find((p) => value.startsWith(p));
  if (prefix !== undefined && chars.length - prefix.length >= MIN_REST_LENGTH) {
    return `${prefix}${ELLIPSIS}${suffix}`;
  }
  return `${ELLIPSIS}${suffix}`;
}

export function hintsOf(bag: SecretBag): Record<string, string> {
  const hint = bag.value === undefined ? undefined : hintFor(bag.value);
  return hint ? { value: hint } : {};
}
