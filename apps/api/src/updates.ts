// Updating the install from the app (docs/plans/prerelease-channel.design.md, sections 5 and 6).
// The API never upgrades anything itself: it drops a request file that the host's root-owned
// `polvo-update` helper picks up, and reads back the status the helper writes into a folder the
// container mounts read-only. What GitHub says here is for showing only; the helper resolves the
// build again from the branch and commit (or version) and checks it on its own.
import { linkSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { PRE_VERSION_RE, VERSION_BRANCH_RE, compareVersions, prereleaseOf, updateStatusSchema } from "@polvo/shared";
import type { UpdateRequestInput, UpdateStatusDto } from "@polvo/shared";

/** The project's repository, when the helper names none (or there is no helper). */
export const DEFAULT_REPO = "polvera-org/polvo-bot";

/** Where the host's helper writes `helper.env` and `status.json`, bound read-only in the container. */
export const STATUS_DIR = "/run/polvo-update";

/** Where the request goes: inside the API's own `ops` folder (a host folder on a server install). */
export const requestDirOf = (dataDir: string): string => path.join(dataDir, "ops", "upgrade");

/** A look at GitHub is kept this long. */
export const CACHE_MS = 5 * 60_000;
/** An unreachable look is kept only this long, so GitHub coming back is seen soon. */
export const UNREACHABLE_MS = 30_000;
/** `?refresh=1` asks GitHub again at most this often (it allows 60 unauthenticated calls an hour). */
export const REFRESH_MIN_MS = 60_000;
/** Builds kept per branch: the same number the pre-release workflow keeps. */
export const BUILDS_PER_BRANCH = 5;

const FETCH_TIMEOUT_MS = 10_000;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const RELEASE_TAG_RE = /^v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)$/;
const FULL_SHA_RE = /^[0-9a-f]{40}$/;
/** One line of the request, as the helper reads it (design 5.2). */
const REQUEST_LINE_RE = /^(schema|id|kind|branch|sha|version)=([A-Za-z0-9._-]{0,64})$/;

// ── GitHub ──────────────────────────────────────────────────────────────────

export interface NewestRelease {
  version: string;
  publishedAt: string | null;
  url: string;
}

export interface LatestLook {
  reachable: boolean;
  /** Null when unreachable, or when the repository has no release. */
  newest: NewestRelease | null;
}

export interface PrereleaseBuild {
  version: string;
  sha: string;
  builtAt: string | null;
  commitUrl: string;
}

export interface PrereleaseLook {
  reachable: boolean;
  /** Highest branch first; each branch's newest builds first, `BUILDS_PER_BRANCH` at most. */
  branches: { branch: string; builds: PrereleaseBuild[] }[];
}

/** The fields of a GitHub release that are read. */
interface GithubRelease {
  tag_name?: unknown;
  draft?: unknown;
  published_at?: unknown;
  created_at?: unknown;
  target_commitish?: unknown;
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** The date GitHub gave (published, else created), or null when neither is one. */
function dateOf(r: GithubRelease): string | null {
  for (const v of [r.published_at, r.created_at])
    if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return v;
  return null;
}

/** The newest official release from `releases/latest`: a `v<version>` tag that is not a pre-release build. */
export function newestOf(body: GithubRelease, repo: string): NewestRelease | null {
  const tag = str(body.tag_name);
  const version = tag ? RELEASE_TAG_RE.exec(tag)?.[1] : undefined;
  if (!version || PRE_VERSION_RE.test(version) || body.draft === true) return null;
  return {
    version,
    publishedAt: dateOf(body),
    // Built here from the checked tag, never GitHub's html_url: the page links to it.
    url: `https://github.com/${repo}/releases/tag/${tag}`,
  };
}

/** The pre-release builds in a release list: tags `prerelease-<version>`, grouped by branch. */
export function buildsOf(list: unknown[], repo: string): PrereleaseLook["branches"] {
  const byBranch = new Map<string, (PrereleaseBuild & { n: number })[]>();
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const r = entry as GithubRelease;
    const tag = str(r.tag_name);
    if (!tag?.startsWith("prerelease-") || r.draft === true) continue;
    const version = tag.slice("prerelease-".length);
    const pre = prereleaseOf(version);
    if (!pre) continue;
    const target = str(r.target_commitish);
    const commit = target && FULL_SHA_RE.test(target) && target.startsWith(pre.sha) ? target : pre.sha;
    const builds = byBranch.get(pre.branch) ?? [];
    builds.push({
      version,
      sha: pre.sha,
      n: pre.n,
      builtAt: dateOf(r),
      commitUrl: `https://github.com/${repo}/commit/${commit}`,
    });
    byBranch.set(pre.branch, builds);
  }
  return [...byBranch.entries()]
    .sort(([a], [b]) => compareVersions(b, a))
    .map(([branch, builds]) => ({
      branch,
      builds: builds
        .sort((a, b) => b.n - a.n)
        .slice(0, BUILDS_PER_BRANCH)
        .map(({ n: _n, ...b }) => b),
    }));
}

export interface DiscoveryDeps {
  fetch: typeof globalThis.fetch;
  now: () => number;
}

/** What the update routes reach outside the process; `ApiDeps.updates` overrides any of it. */
export interface UpdateDeps extends DiscoveryDeps {
  /** The helper's read-only folder (`STATUS_DIR`). */
  statusDir: string;
  /** Where the request is written (`requestDirOf(config.dataDir)`). */
  requestDir: string;
}

export interface Discovery {
  latest(repo: string, o?: { refresh?: boolean }): Promise<LatestLook>;
  prereleases(repo: string, o?: { refresh?: boolean }): Promise<PrereleaseLook>;
}

/**
 * Asks GitHub's public API, unauthenticated, and keeps each answer for `CACHE_MS` (an unreachable
 * one for `UNREACHABLE_MS`), so a page that polls every few seconds asks GitHub once. Calls made at
 * the same time share one request; a look that threw is dropped at once. `refresh` asks again, at
 * most once every `REFRESH_MIN_MS` per address.
 */
export function createDiscovery(deps: DiscoveryDeps): Discovery {
  const cache = new Map<string, { at: number; ttl: number; value: Promise<unknown> }>();
  const refreshed = new Map<string, number>();

  async function getJson(url: string): Promise<{ ok: true; status: number; body: unknown } | { ok: false }> {
    try {
      const res = await deps.fetch(url, {
        headers: { accept: "application/vnd.github+json", "user-agent": "polvo", "x-github-api-version": "2022-11-28" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status === 404) return { ok: true, status: 404, body: null };
      if (!res.ok) return { ok: false };
      const body: unknown = await res.json();
      return { ok: true, status: res.status, body };
    } catch {
      // ignore: offline, timed out, or not JSON; the page says GitHub cannot be reached
      return { ok: false };
    }
  }

  function cached<T>(url: string, refresh: boolean, look: () => Promise<T>): Promise<T> {
    const now = deps.now();
    const hit = cache.get(url);
    let fresh = hit !== undefined && now - hit.at < hit.ttl;
    if (fresh && refresh) {
      const last = refreshed.get(url);
      if (last === undefined || now - last >= REFRESH_MIN_MS) {
        refreshed.set(url, now);
        fresh = false;
      }
    }
    if (fresh) return hit!.value as Promise<T>;
    const value = look();
    const entry: { at: number; ttl: number; value: Promise<unknown> } = { at: now, ttl: CACHE_MS, value };
    cache.set(url, entry);
    void value.then(
      (v) => {
        if ((v as { reachable?: boolean }).reachable === false) entry.ttl = UNREACHABLE_MS;
      },
      () => {
        // ignore: the caller gets this same rejection; here the failed look is only forgotten
        if (cache.get(url) === entry) cache.delete(url);
      },
    );
    return value;
  }

  const api = (repo: string, rest: string) => `https://api.github.com/repos/${repo}${rest}`;

  return {
    latest(repo, o = {}) {
      const url = api(repo, "/releases/latest");
      return cached(url, o.refresh === true, async (): Promise<LatestLook> => {
        const got = await getJson(url);
        if (!got.ok) return { reachable: false, newest: null };
        if (got.status === 404 || typeof got.body !== "object" || got.body === null) return { reachable: true, newest: null };
        return { reachable: true, newest: newestOf(got.body, repo) };
      });
    },
    prereleases(repo, o = {}) {
      const url = api(repo, "/releases?per_page=100");
      return cached(url, o.refresh === true, async (): Promise<PrereleaseLook> => {
        const got = await getJson(url);
        if (!got.ok || !Array.isArray(got.body)) return { reachable: false, branches: [] };
        return { reachable: true, branches: buildsOf(got.body as unknown[], repo) };
      });
    },
  };
}

// ── The helper's files ──────────────────────────────────────────────────────

/** `key=value` lines; the first of a key wins. */
function keyValues(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    if (!out.has(key)) out.set(key, line.slice(at + 1).trim());
  }
  return out;
}

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    // ignore: missing or unreadable is "not there"
    return null;
  }
};

/**
 * The host helper, from its `helper.env` (`schema=1`, `channel=1`, `repo=<owner>/<name>`). Null:
 * no helper (not a server install, or one installed before the helper existed).
 */
export function readHelper(statusDir: string): { repo: string } | null {
  const text = readText(path.join(statusDir, "helper.env"));
  if (text === null) return null;
  const kv = keyValues(text);
  if (kv.get("schema") !== "1" || kv.get("channel") !== "1") return null;
  const repo = kv.get("repo");
  return { repo: repo && REPO_RE.test(repo) ? repo : DEFAULT_REPO };
}

/**
 * The helper's `status.json`, parsed. Missing: null. Malformed: null, and `onMalformed` gets the
 * text so the caller can log it once.
 */
export function readStatus(statusDir: string, onMalformed: (raw: string) => void): UpdateStatusDto | null {
  const raw = readText(path.join(statusDir, "status.json"));
  if (raw === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    // ignore: a broken file is no job; the caller logs it once through onMalformed
    onMalformed(raw);
    return null;
  }
  const parsed = updateStatusSchema.safeParse(json);
  if (!parsed.success) {
    onMalformed(raw);
    return null;
  }
  return parsed.data;
}

/** A request file is there: the helper has not taken it yet (whatever is in it). */
export function requestPending(requestDir: string): boolean {
  try {
    lstatSync(path.join(requestDir, "request"));
    return true;
  } catch {
    // ignore: no request file
    return false;
  }
}

/** When the waiting request file was written (its mtime, ISO); null when there is none. */
export function requestSince(requestDir: string): string | null {
  try {
    return lstatSync(path.join(requestDir, "request")).mtime.toISOString();
  } catch {
    // ignore: no request file
    return null;
  }
}

export interface PendingRequest {
  id: string;
  kind: "release" | "prerelease";
  branch: string | null;
  sha: string | null;
  version: string | null;
}

/** The request waiting for the helper, read back with the helper's own line rule; null if none or unreadable. */
export function readPendingRequest(requestDir: string): PendingRequest | null {
  const text = readText(path.join(requestDir, "request"));
  if (text === null) return null;
  const kv = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const m = REQUEST_LINE_RE.exec(line);
    if (!m || kv.has(m[1]!)) return null;
    kv.set(m[1]!, m[2]!);
  }
  const kind = kv.get("kind");
  const id = kv.get("id");
  if (kv.get("schema") !== "1" || !id || (kind !== "release" && kind !== "prerelease")) return null;
  return { id, kind, branch: kv.get("branch") ?? null, sha: kv.get("sha") ?? null, version: kv.get("version") ?? null };
}

/** The request's lines (design 5.2): only validated tokens, never a URL, digest or flag. */
export function requestText(req: UpdateRequestInput, id: string): string {
  const lines = ["schema=1", `id=${id}`, `kind=${req.kind}`];
  if (req.kind === "prerelease") {
    if (!VERSION_BRANCH_RE.test(req.branch)) throw new Error("not a version branch");
    lines.push(`branch=${req.branch}`, `sha=${req.sha}`);
  } else lines.push(`version=${req.version}`);
  for (const line of lines) if (!REQUEST_LINE_RE.test(line)) throw new Error("a request line the helper would refuse");
  return `${lines.join("\n")}\n`;
}

/**
 * Writes the request atomically: a private temp file in the same folder, then a hard link to
 * `request`, which fails if one is already there (so two requests never overwrite each other),
 * then the temp file is removed. The folder is made private to the API's user if missing.
 */
export function writeRequest(requestDir: string, req: UpdateRequestInput, id: string): void {
  const text = requestText(req, id);
  mkdirSync(requestDir, { recursive: true, mode: 0o700 });
  const tmp = path.join(requestDir, `.request-${id}.tmp`);
  writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
  try {
    linkSync(tmp, path.join(requestDir, "request"));
  } finally {
    unlinkSync(tmp);
  }
}
