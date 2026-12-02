// The connection (contract §1.1): the bot account's token, checked against GitHub, as the screen
// shows it. The token is never stored here; `gh_identity` keeps who it belongs to and what was
// learned about it.
import type { GhIdentity } from "@polvo/db/github";
import {
  GITHUB_EXPIRING_DAYS,
  GITHUB_PERMISSIONS,
  githubConnectionSchema,
  githubScopeSchema,
  type GithubConnectionDto,
  type GithubPermission,
  type GithubScope,
  type GithubTokenStatus,
} from "@polvo/shared";
import { z } from "zod";

import { isGithubError, type GithubApi } from "./api.js";

export const TOKEN_SLOT = "token";

/** GitHub's new fine-grained token page, prefilled where GitHub takes URL parameters. */
export const TOKEN_PAGE_URL =
  "https://github.com/settings/personal-access-tokens/new?name=polvo-bot&description=polvo+reviews+and+fixes&contents=write&pull_requests=write&issues=write&metadata=read&statuses=read&actions=write&organization_projects=write";

/** Cached checks are this fresh at most (contract §1.1). */
export const RECHECK_MS = 10 * 60_000;

export const DEV_MODE_NOTE = "Development mode: reviews are confined by tool rules only.";

export type TokenKind = GithubConnectionDto["tokenKind"];

export function tokenKindOf(token: string): NonNullable<TokenKind> {
  if (token.startsWith("github_pat_")) return "fine_grained";
  if (token.startsWith("ghp_")) return "classic";
  return "unknown";
}

/** `github-authentication-token-expiration`: "2026-12-01 00:00:00 UTC" or "… -0800". */
export function parseExpiry(h: string | null | undefined): Date | null {
  if (!h) return null;
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ?(UTC|[+-]\d{4})?$/.exec(h.trim());
  if (!m) return null;
  const zone = !m[3] || m[3] === "UTC" ? "Z" : `${m[3].slice(0, 3)}:${m[3].slice(3)}`;
  const d = new Date(`${m[1]}T${m[2]}${zone}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** GitHub's names for the permissions, as its token page lists them. */
export const PERMISSION_NAMES: Record<GithubPermission, string> = {
  metadata: "Metadata",
  contents: "Contents",
  pull_requests: "Pull requests",
  issues: "Issues",
  statuses: "Commit statuses",
  actions: "Actions",
};

/** Wanted, not required (design 4.5): their lack is named, but the token still counts as working. */
export const WANTED: readonly GithubScope[] = [{ permission: "statuses", access: "read" }];

/**
 * What the review loop needs, past what the connection needs (issue #57): without Actions read the
 * loop cannot see whether CI ran on a head, so it holds every head (`unknown` in `ci.ts`). The
 * token still counts as working: chat tools and Work do not need it. Its known lack is the DTO's
 * `loopMissing`.
 */
export const LOOP_NEEDS: readonly GithubScope[] = [{ permission: "actions", access: "read" }];

/**
 * Wanted too, for writing (github-loop design §3.2): Actions write lets the review loop re-run a
 * failed CI job once per head. Without it a red CI is taken as real at once.
 */
export const WANTED_WRITE: readonly GithubScope[] = [{ permission: "actions", access: "write" }];

/**
 * May the token re-run CI jobs? Yes unless a 403 taught that it lacks Actions write: a fine-grained
 * token does not list its permissions, so `unknown` is tried once and learned from.
 */
export const mayRerunCi = (scopes: GithubScope[]): boolean => missingOf(scopes, [...WANTED_WRITE]).length === 0;

const accessWords = (a: GithubScope["access"]) => (a === "write" ? "Read and write" : "Read");
const permissionList = (scopes: GithubScope[]) =>
  scopes.map((s) => `${PERMISSION_NAMES[s.permission]}: ${accessWords(s.access)}`).join(", ");

/** What a 403's `x-accepted-github-permissions` says the token lacks. */
export function learnFromForbidden(header: string | null): GithubScope[] {
  if (!header) return [];
  const out: GithubScope[] = [];
  for (const part of header.split(/[;,]/)) {
    const [perm, level] = part.trim().split("=");
    const p = githubScopeSchema.shape.permission.safeParse(perm);
    if (!p.success) continue;
    out.push({ permission: p.data, access: level === "write" ? "read" : "none" });
  }
  return out;
}

/**
 * Whether the token can read CI on `target` (one connected repo): its Actions runs, and its commit
 * statuses when a real commit is known. A read that works says Read; a 403 says what it lacks.
 * Check runs are not probed: a fine-grained token cannot be given Checks.
 */
export async function probeCi(api: GithubApi, target: { fullName: string; sha: string | null }): Promise<GithubScope[]> {
  const out: GithubScope[] = [];
  const probe = async (permission: "actions" | "statuses", read: () => Promise<unknown>) => {
    try {
      await read();
      out.push({ permission, access: "read" });
    } catch (err) {
      if (isGithubError(err) && err.kind === "forbidden" && err.acceptedPermissions) out.push(...learnFromForbidden(err.acceptedPermissions));
      else if (!isGithubError(err) || err.kind === "rate_limited") throw err;
    }
  };
  await probe("actions", () => api.actionsRuns(target.fullName, target.sha ?? "0".repeat(40)));
  if (target.sha) await probe("statuses", () => api.statuses(target.fullName, target.sha!));
  return out;
}

/** Probed scopes over checked ones; a working read never lowers a known write. */
export function withProbed(scopes: GithubScope[], probed: GithubScope[]): GithubScope[] {
  const keep = probed.filter((p) => !(p.access === "read" && scopes.some((s) => s.permission === p.permission && s.access === "write")));
  return mergeScopes(scopes, keep);
}

const scopesSchema = z.array(githubScopeSchema);
export const storedScopes = (v: unknown): GithubScope[] => {
  const p = scopesSchema.safeParse(v);
  return p.success ? p.data : [];
};

/** Learned scopes over the old ones: the latest word on each permission wins. */
export function mergeScopes(old: GithubScope[], learned: GithubScope[]): GithubScope[] {
  const map = new Map(old.map((s) => [s.permission, s.access]));
  for (const s of learned) map.set(s.permission, s.access);
  return [...map].map(([permission, access]) => ({ permission, access }));
}

function scopesFor(kind: TokenKind, oauthScopes: string | null, learned: GithubScope[]): GithubScope[] {
  const classic = (oauthScopes ?? "").split(",").map((s) => s.trim());
  const known = new Map(learned.map((s) => [s.permission, s.access]));
  return GITHUB_PERMISSIONS.map((permission: GithubPermission) => {
    const l = known.get(permission);
    if (l) return { permission, access: l };
    if (permission === "metadata") return { permission, access: "read" as const };
    if (kind === "classic" && classic.includes("repo")) return { permission, access: "write" as const };
    return { permission, access: "unknown" as const };
  });
}

const RANK = { none: 0, unknown: 1, read: 1, write: 2 } as const;
/** What is needed and known to be lacking. `unknown` is not counted as lacking. */
export function missingOf(scopes: GithubScope[], needs: GithubScope[]): GithubScope[] {
  return needs.filter((n) => {
    const have = scopes.find((s) => s.permission === n.permission)?.access ?? "unknown";
    return have !== "unknown" && RANK[have] < RANK[n.access];
  });
}

const days = (ms: number) => Math.max(0, Math.ceil(ms / 86_400_000));

interface Facts {
  status: "ok" | "invalid";
  login: string | null;
  userId: number | null;
  avatarUrl: string | null;
  tokenKind: TokenKind;
  expiresAt: Date | null;
  scopes: GithubScope[];
  checkedAt: Date;
}

/** The DTO from what is known, at `now`, for what enabled automations need. */
export function connectionDto(f: Facts, o: { now: Date; needs: GithubScope[]; devMode: boolean }): GithubConnectionDto {
  const base = {
    login: f.status === "invalid" ? null : f.login,
    userId: f.status === "invalid" ? null : f.userId,
    avatarUrl: f.status === "invalid" ? null : safeUrl(f.avatarUrl),
    tokenKind: f.tokenKind,
    scopes: f.status === "invalid" ? [] : f.scopes,
    expiresAt: f.expiresAt ? f.expiresAt.toISOString() : null,
    tokenPageUrl: TOKEN_PAGE_URL,
    checkedAt: f.checkedAt.toISOString(),
  };
  const missing = f.status === "invalid" ? [] : missingOf(f.scopes, o.needs);
  const left = f.expiresAt ? f.expiresAt.getTime() - o.now.getTime() : null;
  const who = `Connected as ${f.login ?? "the bot account"}.`;
  const expiry =
    left === null ? " The token never expires." : ` The token expires in ${days(left)} day${days(left) === 1 ? "" : "s"}.`;
  let status: GithubTokenStatus = "ok";
  let message = `${who}${expiry}`;
  let fix: string | undefined;
  if (f.status === "invalid") {
    status = "invalid";
    message = "GitHub didn't accept this token.";
    fix = "Copy it again, or make a new one on GitHub's token page.";
  } else if (left !== null && left <= 0) {
    status = "expired";
    message = `The token ran out on ${f.expiresAt!.toISOString().slice(0, 10)}.`;
    fix = "Make a new token and paste it here.";
  } else if (missing.length) {
    status = "insufficient_scopes";
    message = `${who} The token lacks ${permissionList(missing)}.`;
    fix = `On GitHub, give the token ${permissionList(missing)}, then check again.`;
  } else if (left !== null && left <= GITHUB_EXPIRING_DAYS * 86_400_000) {
    status = "expiring";
    fix = "Make a new token before then and paste it here.";
  }
  const works = status === "ok" || status === "expiring";
  // Known to lack what the loop needs: said by the screen from `loopMissing`, not in `message`.
  const loopMissing = works || status === "insufficient_scopes" ? missingOf(f.scopes, [...LOOP_NEEDS]) : [];
  const wanted = works ? missingOf(f.scopes, [...WANTED]) : [];
  if (wanted.length) {
    const names = wanted.map((w) => PERMISSION_NAMES[w.permission]).join(" or ");
    message += ` It can't read ${names}, so polvo can't read CI results.`;
  }
  if (loopMissing.length || wanted.length) fix ??= `On GitHub, give the token ${permissionList([...loopMissing, ...wanted])}, then check again.`;
  const unread = new Set([...loopMissing, ...wanted].map((w) => w.permission));
  const writes = works ? missingOf(f.scopes, [...WANTED_WRITE]).filter((w) => !unread.has(w.permission)) : [];
  if (writes.length) {
    message += " It can't re-run a failed CI job, so polvo takes a red CI as real at once.";
    fix ??= `Optional: on GitHub, give the token ${permissionList(writes)} to let polvo re-run a failed CI job once.`;
  }
  if (!fix && o.devMode) fix = DEV_MODE_NOTE;
  return githubConnectionSchema.parse({ ...base, status, message, ...(fix ? { fix } : {}), missing, loopMissing });
}

function safeUrl(u: string | null): string | null {
  if (!u) return null;
  try {
    return new URL(u).protocol === "https:" || new URL(u).protocol === "http:" ? u : null;
  } catch {
    return null; // ignore: not a URL, so no avatar
  }
}

export const missingConnection = (): GithubConnectionDto =>
  githubConnectionSchema.parse({
    status: "missing",
    message: "No token yet.",
    fix: "Paste the bot account's token to connect.",
    login: null,
    userId: null,
    avatarUrl: null,
    tokenKind: null,
    scopes: [],
    missing: [],
    loopMissing: [],
    expiresAt: null,
    tokenPageUrl: TOKEN_PAGE_URL,
    checkedAt: null,
  });

/** Asks GitHub who the token belongs to. Network trouble throws; a refusal is `invalid`. */
export async function checkToken(
  api: GithubApi,
  token: string,
  o: { now: Date; learned: GithubScope[] },
): Promise<Facts> {
  const tokenKind = tokenKindOf(token);
  try {
    const me = await api.user();
    return {
      status: "ok",
      login: me.user.login,
      userId: me.user.id,
      avatarUrl: me.user.avatar_url ?? null,
      tokenKind,
      expiresAt: parseExpiry(me.expiration),
      scopes: scopesFor(tokenKind, me.oauthScopes, o.learned),
      checkedAt: o.now,
    };
  } catch (err) {
    if (isGithubError(err) && (err.kind === "unauthorized" || err.kind === "forbidden"))
      return {
        status: "invalid",
        login: null,
        userId: null,
        avatarUrl: null,
        tokenKind,
        expiresAt: null,
        scopes: [],
        checkedAt: o.now,
      };
    throw err;
  }
}

/** Facts back from the stored identity row. */
export function factsOf(row: GhIdentity): Facts {
  return {
    status: row.status === "invalid" ? "invalid" : "ok",
    login: row.login,
    userId: row.userId,
    avatarUrl: row.avatarUrl,
    tokenKind: (row.tokenKind as TokenKind) ?? null,
    expiresAt: row.expiresAt,
    scopes: storedScopes(row.scopes),
    checkedAt: row.checkedAt ?? new Date(0),
  };
}

/** The identity row for facts. */
export const identityOf = (f: Facts) => ({
  userId: f.userId,
  login: f.login,
  avatarUrl: f.avatarUrl,
  tokenKind: f.tokenKind,
  expiresAt: f.expiresAt,
  scopes: f.scopes,
  status: f.status,
  message: null,
  checkedAt: f.checkedAt,
});

export type ConnectionFacts = Facts;
