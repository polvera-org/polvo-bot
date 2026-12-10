// The update logic behind `/api/instance/update` (src/updates.ts), with no server: GitHub
// discovery over a stubbed fetch (filtering, order, cache, refresh), the helper's files read from
// a temp folder, and the request file written exactly as the host helper parses it.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CACHE_MS,
  DEFAULT_REPO,
  REFRESH_MIN_MS,
  UNREACHABLE_MS,
  createDiscovery,
  readHelper,
  readPendingRequest,
  readStatus,
  requestPending,
  requestSince,
  writeRequest,
} from "../src/updates.js";

const SHA_A = "3f2a9c1b7d04";
const SHA_B = "0a1b2c3d4e5f";
const SHA_C = "aaaaaaaaaaaa";

interface Rel {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  created_at?: string;
  html_url?: string;
  target_commitish?: string;
}

const rel = (tag: string, o: Partial<Rel> = {}): Rel => ({
  tag_name: tag,
  draft: false,
  prerelease: tag.startsWith("prerelease-"),
  published_at: "2026-12-07T10:15:00Z",
  created_at: "2026-12-07T10:00:00Z",
  html_url: `https://github.com/${DEFAULT_REPO}/releases/tag/${tag}`,
  target_commitish: "v0.5.0",
  ...o,
});

/** A fetch that answers from `routes` (path after the repo → body or status) and counts calls. */
function stubFetch(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const fetch = (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    const key = url.replace(`https://api.github.com/repos/${DEFAULT_REPO}`, "");
    const body = routes[key];
    if (body === undefined) return Promise.resolve(new Response("{}", { status: 404 }));
    if (body instanceof Error) return Promise.reject(body);
    if (typeof body === "number") return Promise.resolve(new Response("{}", { status: body }));
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  };
  return { fetch, calls };
}

const LIST = "/releases?per_page=100";
const LATEST = "/releases/latest";

describe("discovery: the newest official release", () => {
  it("reads releases/latest as a version without its v", async () => {
    const { fetch } = stubFetch({ [LATEST]: rel("v0.5.0", { published_at: "2026-12-01T00:00:00Z" }) });
    const d = createDiscovery({ fetch, now: () => 0 });
    expect(await d.latest(DEFAULT_REPO)).toEqual({
      reachable: true,
      newest: { version: "0.5.0", publishedAt: "2026-12-01T00:00:00Z", url: `https://github.com/${DEFAULT_REPO}/releases/tag/v0.5.0` },
    });
  });

  it("builds the release's address itself, never GitHub's html_url", async () => {
    const { fetch } = stubFetch({ [LATEST]: rel("v0.6.0", { html_url: "javascript:alert(1)" }) });
    const got = await createDiscovery({ fetch, now: () => 0 }).latest(DEFAULT_REPO);
    expect(got.newest?.url).toBe(`https://github.com/${DEFAULT_REPO}/releases/tag/v0.6.0`);
  });

  it("gives no publish date rather than one that is not a date", async () => {
    const { fetch } = stubFetch({ [LATEST]: rel("v0.6.0", { published_at: "<b>x</b>", created_at: "soon" }) });
    expect((await createDiscovery({ fetch, now: () => 0 }).latest(DEFAULT_REPO)).newest?.publishedAt).toBeNull();
  });

  it("says no release when there is none, and ignores a tag that is not a release's", async () => {
    expect(await createDiscovery({ fetch: stubFetch({}).fetch, now: () => 0 }).latest(DEFAULT_REPO)).toEqual({
      reachable: true,
      newest: null,
    });
    for (const tag of ["prerelease-0.5.0-pre.1.g3f2a9c1b7d04", "v0.5.0-pre.1.g3f2a9c1b7d04", "latest", "v0.5"]) {
      const { fetch } = stubFetch({ [LATEST]: rel(tag) });
      expect((await createDiscovery({ fetch, now: () => 0 }).latest(DEFAULT_REPO)).newest, tag).toBeNull();
    }
  });

  it("is unreachable on a network error, a server error, a rate limit or a body that is not JSON", async () => {
    for (const answer of [new Error("offline"), 500, 403]) {
      const { fetch } = stubFetch({ [LATEST]: answer });
      expect(await createDiscovery({ fetch, now: () => 0 }).latest(DEFAULT_REPO)).toEqual({ reachable: false, newest: null });
    }
    const notJson = (() => Promise.resolve(new Response("<html>", { status: 200 }))) as typeof globalThis.fetch;
    expect((await createDiscovery({ fetch: notJson, now: () => 0 }).latest(DEFAULT_REPO)).reachable).toBe(false);
  });

  it("asks the repository it is given", async () => {
    const { fetch, calls } = stubFetch({});
    await createDiscovery({ fetch, now: () => 0 }).latest("someone/fork");
    expect(calls).toEqual(["https://api.github.com/repos/someone/fork/releases/latest"]);
  });
});

describe("discovery: pre-release builds", () => {
  const list = [
    rel("v0.4.0", { prerelease: false }),
    rel("v0.5.0-rc.1", { prerelease: true }),
    // Six builds of v0.5.0, out of order: the newest five are kept.
    ...[1200, 1287, 1100, 1250, 1001, 1260].map((n, i) =>
      rel(`prerelease-0.5.0-pre.${n}.g${String(i).repeat(12)}`, { published_at: `2026-12-0${i + 1}T00:00:00Z` }),
    ),
    rel(`prerelease-0.6.0-pre.7.g${SHA_A}`, { target_commitish: `${SHA_A}${"1".repeat(28)}` }),
    rel(`prerelease-0.4.1-pre.3.g${SHA_B}`),
    // Not a build: a draft, a name that does not parse, an upper-case sha.
    rel(`prerelease-0.5.0-pre.9999.g${SHA_C}`, { draft: true }),
    rel("prerelease-0.5.0-pre.x.gzzz"),
    rel("prerelease-0.5.0-pre.5.g3F2A9C1B7D04"),
    rel(`prerelease-v0.5.0-pre.5.g${SHA_A}`),
  ];

  it("keeps the newest five builds of each branch, highest branch first, newest build first", async () => {
    const { fetch } = stubFetch({ [LIST]: list });
    const got = await createDiscovery({ fetch, now: () => 0 }).prereleases(DEFAULT_REPO);
    expect(got.reachable).toBe(true);
    expect(got.branches.map((b) => b.branch)).toEqual(["v0.6.0", "v0.5.0", "v0.4.1"]);
    expect(got.branches[1]!.builds.map((b) => b.version)).toEqual([
      "0.5.0-pre.1287.g111111111111",
      "0.5.0-pre.1260.g555555555555",
      "0.5.0-pre.1250.g333333333333",
      "0.5.0-pre.1200.g000000000000",
      "0.5.0-pre.1100.g222222222222",
    ]);
    expect(got.branches[1]!.builds[0]).toEqual({
      version: "0.5.0-pre.1287.g111111111111",
      sha: "111111111111",
      builtAt: "2026-12-02T00:00:00Z",
      commitUrl: `https://github.com/${DEFAULT_REPO}/commit/111111111111`,
    });
    // The full commit when the release was made from one (gh release create --target <sha>).
    expect(got.branches[0]!.builds[0]!.commitUrl).toBe(`https://github.com/${DEFAULT_REPO}/commit/${SHA_A}${"1".repeat(28)}`);
  });

  it("falls back to when the release was made when it has no publish date", async () => {
    const { fetch } = stubFetch({ [LIST]: [rel(`prerelease-0.5.0-pre.1.g${SHA_A}`, { published_at: null })] });
    const got = await createDiscovery({ fetch, now: () => 0 }).prereleases(DEFAULT_REPO);
    expect(got.branches[0]!.builds[0]!.builtAt).toBe("2026-12-07T10:00:00Z");
  });

  it("skips entries that are not releases instead of failing the list", async () => {
    const { fetch } = stubFetch({ [LIST]: [null, 7, "x", [], rel(`prerelease-0.5.0-pre.1.g${SHA_A}`)] });
    const got = await createDiscovery({ fetch, now: () => 0 }).prereleases(DEFAULT_REPO);
    expect(got.reachable).toBe(true);
    expect(got.branches[0]!.builds.map((b) => b.sha)).toEqual([SHA_A]);
  });

  it("gives no build date rather than one that is not a date", async () => {
    const { fetch } = stubFetch({ [LIST]: [rel(`prerelease-0.5.0-pre.1.g${SHA_A}`, { published_at: "<b>x</b>", created_at: "soon" })] });
    const got = await createDiscovery({ fetch, now: () => 0 }).prereleases(DEFAULT_REPO);
    expect(got.branches[0]!.builds[0]!.builtAt).toBeNull();
  });

  it("is unreachable when GitHub fails or answers something that is not a list", async () => {
    for (const answer of [new Error("offline"), 502, { message: "nope" }]) {
      const { fetch } = stubFetch({ [LIST]: answer });
      expect(await createDiscovery({ fetch, now: () => 0 }).prereleases(DEFAULT_REPO)).toEqual({ reachable: false, branches: [] });
    }
  });
});

describe("discovery: cache", () => {
  it("answers from the last look for five minutes, then asks again", async () => {
    let now = 0;
    const { fetch, calls } = stubFetch({ [LATEST]: rel("v0.5.0"), [LIST]: [] });
    const d = createDiscovery({ fetch, now: () => now });
    await d.latest(DEFAULT_REPO);
    await d.prereleases(DEFAULT_REPO);
    now = CACHE_MS - 1;
    await d.latest(DEFAULT_REPO);
    await d.prereleases(DEFAULT_REPO);
    expect(calls).toHaveLength(2);
    now = CACHE_MS;
    await d.latest(DEFAULT_REPO);
    expect(calls).toHaveLength(3);
  });

  it("keeps an unreachable answer for a short while only, so a page polling every few seconds does not hammer GitHub", async () => {
    let now = 0;
    const { fetch, calls } = stubFetch({ [LATEST]: 500 });
    const d = createDiscovery({ fetch, now: () => now });
    await d.latest(DEFAULT_REPO);
    now = UNREACHABLE_MS - 1;
    await d.latest(DEFAULT_REPO);
    expect(calls).toHaveLength(1);
    now = UNREACHABLE_MS;
    await d.latest(DEFAULT_REPO);
    expect(calls).toHaveLength(2);
    expect(UNREACHABLE_MS).toBeLessThan(CACHE_MS);
  });

  it("never keeps a look that threw", async () => {
    let calls = 0;
    const fetch = (() => {
      calls += 1;
      // A body whose json() throws past the parse: a bug, not GitHub being down.
      return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve([{ get tag_name(): never { throw new Error("boom"); } }]) } as unknown as Response);
    }) as typeof globalThis.fetch;
    const d = createDiscovery({ fetch, now: () => 0 });
    await expect(d.prereleases(DEFAULT_REPO)).rejects.toThrow("boom");
    await expect(d.prereleases(DEFAULT_REPO)).rejects.toThrow("boom");
    expect(calls).toBe(2);
  });

  it("shares one look between calls made at the same time", async () => {
    const { fetch, calls } = stubFetch({ [LATEST]: rel("v0.5.0") });
    const d = createDiscovery({ fetch, now: () => 0 });
    const [a, b] = await Promise.all([d.latest(DEFAULT_REPO), d.latest(DEFAULT_REPO)]);
    expect(a).toEqual(b);
    expect(calls).toHaveLength(1);
  });

  it("asks again on refresh, at most once a minute", async () => {
    let now = 1_000_000;
    const { fetch, calls } = stubFetch({ [LATEST]: rel("v0.5.0") });
    const d = createDiscovery({ fetch, now: () => now });
    await d.latest(DEFAULT_REPO);
    await d.latest(DEFAULT_REPO, { refresh: true });
    expect(calls).toHaveLength(2);
    now += REFRESH_MIN_MS - 1;
    await d.latest(DEFAULT_REPO, { refresh: true });
    expect(calls).toHaveLength(2);
    now += 1;
    await d.latest(DEFAULT_REPO, { refresh: true });
    expect(calls).toHaveLength(3);
  });

  it("keeps each repository apart", async () => {
    const { fetch, calls } = stubFetch({});
    const d = createDiscovery({ fetch, now: () => 0 });
    await d.latest(DEFAULT_REPO);
    await d.latest("someone/fork");
    expect(calls).toHaveLength(2);
  });
});

describe("the helper's files", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "polvo-update-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("finds the helper from helper.env, with its repository", () => {
    expect(readHelper(dir)).toBeNull();
    writeFileSync(path.join(dir, "helper.env"), "schema=1\nchannel=1\nrepo=someone/fork\n");
    expect(readHelper(dir)).toEqual({ repo: "someone/fork" });
  });

  it("uses the project's repository when helper.env names none or a bad one", () => {
    writeFileSync(path.join(dir, "helper.env"), "schema=1\nchannel=1\n");
    expect(readHelper(dir)).toEqual({ repo: DEFAULT_REPO });
    writeFileSync(path.join(dir, "helper.env"), "schema=1\nchannel=1\nrepo=https://evil.test/x\n");
    expect(readHelper(dir)).toEqual({ repo: DEFAULT_REPO });
  });

  it("has no helper for a schema or channel it does not know", () => {
    writeFileSync(path.join(dir, "helper.env"), "schema=2\nchannel=1\n");
    expect(readHelper(dir)).toBeNull();
    writeFileSync(path.join(dir, "helper.env"), "schema=1\n");
    expect(readHelper(dir)).toBeNull();
  });

  const status = {
    schema: 1,
    id: "0b8f0e6e-3c1a-4b5e-9a57-1b2c3d4e5f60",
    kind: "release",
    state: "succeeded",
    step: "done",
    from: "0.4.0",
    to: "0.5.0",
    branch: null,
    sha: null,
    backup: "pre-upgrade-0.4.0-to-0.5.0-20261207T101500Z.tar",
    verified: true,
    message: "Updated.",
    log: ["done"],
    exitCode: 0,
    startedAt: "2026-12-07T10:15:00Z",
    updatedAt: "2026-12-07T10:20:00Z",
    finishedAt: "2026-12-07T10:20:00Z",
  };

  it("reads status.json; none is no job", () => {
    const bad: string[] = [];
    expect(readStatus(dir, (raw) => bad.push(raw))).toBeNull();
    writeFileSync(path.join(dir, "status.json"), JSON.stringify(status));
    expect(readStatus(dir, (raw) => bad.push(raw))).toEqual(status);
    expect(bad).toEqual([]);
  });

  it("reads a malformed status.json as no job, and says so", () => {
    for (const text of ["{not json", JSON.stringify({ ...status, state: "exploded" }), "[]"]) {
      writeFileSync(path.join(dir, "status.json"), text);
      const bad: string[] = [];
      expect(readStatus(dir, (raw) => bad.push(raw))).toBeNull();
      expect(bad).toEqual([text]);
    }
  });

  it("writes the request exactly as the helper parses it, atomically and private", () => {
    const reqDir = path.join(dir, "ops", "upgrade");
    expect(requestPending(reqDir)).toBe(false);
    writeRequest(reqDir, { kind: "prerelease", branch: "v0.5.0", sha: SHA_A }, "0b8f0e6e-3c1a-4b5e-9a57-1b2c3d4e5f60");
    const file = path.join(reqDir, "request");
    expect(readFileSync(file, "utf8")).toBe(
      `schema=1\nid=0b8f0e6e-3c1a-4b5e-9a57-1b2c3d4e5f60\nkind=prerelease\nbranch=v0.5.0\nsha=${SHA_A}\n`,
    );
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    expect(lstatSync(reqDir).mode & 0o777).toBe(0o700);
    // Only the request: the temp file it was written through is gone.
    expect(readdirSync(reqDir)).toEqual(["request"]);
    expect(requestPending(reqDir)).toBe(true);
    expect(readPendingRequest(reqDir)).toEqual({
      id: "0b8f0e6e-3c1a-4b5e-9a57-1b2c3d4e5f60",
      kind: "prerelease",
      branch: "v0.5.0",
      sha: SHA_A,
      version: null,
    });
  });

  it("writes a release request with its version and nothing else", () => {
    const reqDir = path.join(dir, "up");
    mkdirSync(reqDir);
    writeRequest(reqDir, { kind: "release", version: "0.5.0" }, "11111111-2222-4333-8444-555555555555");
    expect(readFileSync(path.join(reqDir, "request"), "utf8")).toBe(
      "schema=1\nid=11111111-2222-4333-8444-555555555555\nkind=release\nversion=0.5.0\n",
    );
    expect(readPendingRequest(reqDir)?.version).toBe("0.5.0");
  });

  it("refuses to write over a request that is already there", () => {
    const reqDir = path.join(dir, "up");
    writeRequest(reqDir, { kind: "release", version: "0.5.0" }, "11111111-2222-4333-8444-555555555555");
    expect(() => writeRequest(reqDir, { kind: "release", version: "0.6.0" }, "22222222-2222-4333-8444-555555555555")).toThrow();
    expect(readPendingRequest(reqDir)?.version).toBe("0.5.0");
    expect(readdirSync(reqDir)).toEqual(["request"]);
  });

  it("says since when a request has been waiting", () => {
    const reqDir = path.join(dir, "up");
    expect(requestSince(reqDir)).toBeNull();
    writeRequest(reqDir, { kind: "release", version: "0.5.0" }, "11111111-2222-4333-8444-555555555555");
    const since = requestSince(reqDir);
    expect(since).not.toBeNull();
    expect(Math.abs(Date.parse(since!) - Date.now())).toBeLessThan(60_000);
  });

  it("counts any request file as pending, even one it cannot read", () => {
    const reqDir = path.join(dir, "up");
    mkdirSync(reqDir);
    writeFileSync(path.join(reqDir, "request"), "garbage");
    expect(requestPending(reqDir)).toBe(true);
    expect(readPendingRequest(reqDir)).toBeNull();
    expect(existsSync(path.join(reqDir, "request"))).toBe(true);
  });
});
