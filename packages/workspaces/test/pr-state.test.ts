// The proposals watcher's GitHub calls: `getPr` reads a pull request's state (and, once merged,
// whether its merge commit has the head as a parent); `updatePr` changes its base, title or body.
// Both answer a failure instead of throwing, and keep the token out of the result.
import { describe, expect, test } from "vitest";

import { createWorkspaces, prPushTarget } from "../src/index.js";
import type { FetchLike } from "../src/index.js";

const API = "http://127.0.0.1:4555";
const HEAD = "a".repeat(40);
const MERGE = "b".repeat(40);

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

function stub(replies: Record<string, Reply | ((body: unknown) => Reply)>) {
  const calls: { method: string; url: string; body: unknown; auth: string | undefined }[] = [];
  const fetch: FetchLike = (url, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ method, url, body, auth: init?.headers?.Authorization });
    const r = replies[`${method} ${url.slice(API.length)}`];
    const reply = typeof r === "function" ? r(body) : (r ?? { status: 404, body: {} });
    return Promise.resolve(
      new Response(JSON.stringify(reply.body ?? {}), {
        status: reply.status,
        headers: reply.headers ?? {},
      }),
    );
  };
  return { calls, ws: createWorkspaces({ fetch, githubApiBase: API }) };
}

const pr = (o: Record<string, unknown> = {}) => ({
  number: 12,
  state: "open",
  merged: false,
  merge_commit_sha: null,
  title: "Lower",
  body: "Body",
  base: { ref: "main" },
  head: { ref: "polvo/lower", sha: HEAD, repo: { full_name: "Acme/App" } },
  ...o,
});

const ref = { remoteUrl: "git@github.com:acme/app.git", number: 12, token: "ghp_secret" };

describe("getPr", () => {
  test("an open pull request", async () => {
    const { ws, calls } = stub({ "GET /repos/acme/app/pulls/12": { status: 200, body: pr() } });
    const r = await ws.getPr(ref);
    expect(r).toEqual({
      ok: true,
      value: {
        number: 12,
        state: "open",
        merged: false,
        base: "main",
        headRef: "polvo/lower",
        headSha: HEAD,
        headRepo: "acme/app",
        title: "Lower",
        body: "Body",
        mergeCommitSha: null,
        mergeParents: null,
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.auth).toBe("Bearer ghp_secret");
    expect(JSON.stringify(r)).not.toContain("ghp_secret");
  });

  test("a merged one reads its merge commit's parents", async () => {
    const { ws } = stub({
      "GET /repos/acme/app/pulls/12": {
        status: 200,
        body: pr({ state: "closed", merged: true, merge_commit_sha: MERGE }),
      },
      [`GET /repos/acme/app/commits/${MERGE}`]: {
        status: 200,
        body: { sha: MERGE, parents: [{ sha: "c".repeat(40) }, { sha: HEAD }] },
      },
    });
    const r = await ws.getPr(ref);
    expect(r).toMatchObject({
      ok: true,
      value: { state: "closed", merged: true, mergeCommitSha: MERGE, mergeParents: ["c".repeat(40), HEAD] },
    });
  });

  test("a merge commit that cannot be read leaves the parents unknown", async () => {
    const { ws } = stub({
      "GET /repos/acme/app/pulls/12": {
        status: 200,
        body: pr({ state: "closed", merged_at: "2026-11-20T00:00:00Z", merge_commit_sha: MERGE }),
      },
    });
    expect(await ws.getPr(ref)).toMatchObject({ ok: true, value: { merged: true, mergeParents: null } });
  });

  test("failures are answers: no token, not GitHub, auth, not found, rate limits, errors", async () => {
    const reset = Math.floor(Date.now() / 1000) + 600;
    const { ws, calls } = stub({
      "GET /repos/acme/app/pulls/1": { status: 401, body: { message: "Bad credentials" } },
      "GET /repos/acme/app/pulls/2": { status: 403, body: { message: "Resource not accessible" } },
      "GET /repos/acme/app/pulls/3": { status: 404, body: {} },
      "GET /repos/acme/app/pulls/4": {
        status: 403,
        body: { message: "API rate limit exceeded" },
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) },
      },
      "GET /repos/acme/app/pulls/5": { status: 429, body: {}, headers: { "retry-after": "30" } },
      "GET /repos/acme/app/pulls/6": { status: 502, body: {} },
      "GET /repos/acme/app/pulls/7": { status: 200, body: { message: "not a pull request" } },
    });
    expect(await ws.getPr({ ...ref, token: null })).toMatchObject({ ok: false, reason: "no_token" });
    expect(await ws.getPr({ ...ref, remoteUrl: "https://gitlab.com/a/b.git" })).toMatchObject({
      ok: false,
      reason: "not_github",
    });
    expect(calls).toHaveLength(0);
    const at = (n: number) => ws.getPr({ ...ref, number: n });
    expect(await at(1)).toMatchObject({ ok: false, reason: "auth", status: 401 });
    expect(await at(2)).toMatchObject({ ok: false, reason: "auth", status: 403 });
    expect(await at(3)).toMatchObject({ ok: false, reason: "not_found" });
    expect(await at(4)).toMatchObject({ ok: false, reason: "rate_limited", retryAt: reset * 1000 });
    const before = Date.now();
    const r5 = await at(5);
    expect(r5).toMatchObject({ ok: false, reason: "rate_limited" });
    expect(r5.ok ? 0 : r5.retryAt!).toBeGreaterThanOrEqual(before + 30_000);
    expect(await at(6)).toMatchObject({ ok: false, reason: "failed", status: 502 });
    expect(await at(7)).toMatchObject({ ok: false, reason: "failed" });
    for (const n of [1, 2, 4, 5])
      expect(JSON.stringify(await at(n))).not.toContain("ghp_secret");
  });

  test("a network failure is an answer too, and a bad number is refused", async () => {
    const ws = createWorkspaces({ fetch: () => Promise.reject(new Error("ECONNRESET")), githubApiBase: API });
    expect(await ws.getPr(ref)).toMatchObject({ ok: false, reason: "failed", status: null });
    await expect(ws.getPr({ ...ref, number: 0 })).rejects.toMatchObject({ code: "config" });
  });

  test("an explicit repository names a GitHub API stand-in", async () => {
    const { ws, calls } = stub({ "GET /repos/o/r/pulls/12": { status: 200, body: pr() } });
    const r = await ws.getPr({ ...ref, remoteUrl: "/srv/fake/o/r.git", repo: { owner: "o", repo: "r" } });
    expect(r.ok).toBe(true);
    expect(calls[0]!.url).toBe(`${API}/repos/o/r/pulls/12`);
  });
});

describe("updatePr", () => {
  test("retargets the base and sends only what changes", async () => {
    const { ws, calls } = stub({
      "PATCH /repos/acme/app/pulls/12": (body) => ({
        status: 200,
        body: pr({ base: { ref: (body as { base: string }).base } }),
      }),
    });
    const r = await ws.updatePr({ ...ref, base: "main" });
    expect(r).toMatchObject({ ok: true, value: { base: "main" } });
    expect(calls[0]).toMatchObject({ method: "PATCH", body: { base: "main" }, auth: "Bearer ghp_secret" });
  });

  test("caps the title and body as openPr does", async () => {
    const { ws, calls } = stub({ "PATCH /repos/acme/app/pulls/12": { status: 200, body: pr() } });
    await ws.updatePr({ ...ref, title: "t".repeat(300), body: "b".repeat(70_000) });
    const sent = calls[0]!.body as { title: string; body: string; base?: string };
    expect(sent.title).toHaveLength(256);
    expect(sent.body).toHaveLength(60_000);
    expect(sent.base).toBeUndefined();
  });

  test("refuses a bad base name and an empty change; a refused token is an answer", async () => {
    const { ws, calls } = stub({ "PATCH /repos/acme/app/pulls/12": { status: 403, body: {} } });
    await expect(ws.updatePr({ ...ref, base: "-x" })).rejects.toBeTruthy();
    await expect(ws.updatePr({ ...ref })).rejects.toMatchObject({ code: "config" });
    expect(calls).toHaveLength(0);
    expect(await ws.updatePr({ ...ref, base: "main" })).toMatchObject({ ok: false, reason: "auth" });
    expect(await ws.updatePr({ ...ref, base: "main", token: null })).toMatchObject({
      ok: false,
      reason: "no_token",
    });
  });
});

describe("landedPr (#224)", () => {
  const TIP = "c".repeat(40);
  const list = `GET /repos/acme/app/pulls?state=closed&head=${encodeURIComponent("acme:agent/x")}&per_page=10`;
  const ask = { remoteUrl: "git@github.com:acme/app.git", branch: "agent/x", sha: TIP, token: "ghp_secret" };
  const merged = (o: Record<string, unknown> = {}) =>
    pr({
      number: 189,
      state: "closed",
      merged_at: "2026-12-04T10:00:00Z",
      html_url: "https://github.com/acme/app/pull/189",
      head: { ref: "agent/x", sha: HEAD },
      ...o,
    });

  test("a merged pull request of the branch whose head holds the commit", async () => {
    const { ws, calls } = stub({
      [list]: { status: 200, body: [merged()] },
      [`GET /repos/acme/app/compare/${HEAD}...${TIP}`]: { status: 200, body: { status: "behind" } },
    });
    expect(await ws.landedPr(ask)).toEqual({
      ok: true,
      value: { number: 189, url: "https://github.com/acme/app/pull/189" },
    });
    expect(calls.every((c) => c.auth === "Bearer ghp_secret")).toBe(true);
    // Its head is the commit itself: no comparison needed.
    const same = stub({ [list]: { status: 200, body: [merged({ head: { ref: "agent/x", sha: TIP } })] } });
    expect(await same.ws.landedPr(ask)).toMatchObject({ ok: true, value: { number: 189 } });
    expect(same.calls).toHaveLength(1);
  });

  test("a compare that cannot be read passes to the next pull request; identical holds the commit", async () => {
    const NEXT = "d".repeat(40);
    const next = merged({
      number: 191,
      html_url: "https://github.com/acme/app/pull/191",
      head: { ref: "agent/x", sha: NEXT },
    });
    const { ws, calls } = stub({
      [list]: { status: 200, body: [merged(), next] },
      [`GET /repos/acme/app/compare/${NEXT}...${TIP}`]: { status: 200, body: { status: "identical" } },
    });
    expect(await ws.landedPr(ask)).toEqual({
      ok: true,
      value: { number: 191, url: "https://github.com/acme/app/pull/191" },
    });
    // The list, the unreadable compare of #189, then the compare of #191.
    expect(calls).toHaveLength(3);
  });

  test("none when the commit is not in it, the pull request was closed unmerged, or there is none", async () => {
    for (const status of ["ahead", "diverged"]) {
      const { ws } = stub({
        [list]: { status: 200, body: [merged()] },
        [`GET /repos/acme/app/compare/${HEAD}...${TIP}`]: { status: 200, body: { status } },
      });
      expect(await ws.landedPr(ask)).toEqual({ ok: true, value: null });
    }
    // GitHub does not know the commit at all.
    const unknown = stub({ [list]: { status: 200, body: [merged()] } });
    expect(await unknown.ws.landedPr(ask)).toEqual({ ok: true, value: null });
    const closed = stub({ [list]: { status: 200, body: [merged({ merged_at: null })] } });
    expect(await closed.ws.landedPr(ask)).toEqual({ ok: true, value: null });
    expect(closed.calls).toHaveLength(1);
    const none = stub({ [list]: { status: 200, body: [] } });
    expect(await none.ws.landedPr(ask)).toEqual({ ok: true, value: null });
  });

  test("with bases: a merged pull request into another branch (a lower one of a stack) does not count", async () => {
    const lower = merged({ number: 190, html_url: "https://github.com/acme/app/pull/190", base: { ref: "polvo/lower" } });
    const into = merged({ head: { ref: "agent/x", sha: TIP } });
    const { ws, calls } = stub({
      [list]: { status: 200, body: [{ ...lower, head: { ref: "agent/x", sha: TIP } }, into] },
    });
    // The one into the base counts; the one into polvo/lower is passed over, nothing compared.
    expect(await ws.landedPr({ ...ask, bases: ["main"] })).toEqual({
      ok: true,
      value: { number: 189, url: "https://github.com/acme/app/pull/189" },
    });
    expect(calls).toHaveLength(1);
    // Only merged into another branch: not landed.
    const only = stub({ [list]: { status: 200, body: [{ ...lower, head: { ref: "agent/x", sha: TIP } }] } });
    expect(await only.ws.landedPr({ ...ask, bases: ["main", "polvo/base"] })).toEqual({ ok: true, value: null });
    // A base GitHub did not name does not count either.
    const unnamed = stub({ [list]: { status: 200, body: [merged({ base: null, head: { ref: "agent/x", sha: TIP } })] } });
    expect(await unnamed.ws.landedPr({ ...ask, bases: ["main"] })).toEqual({ ok: true, value: null });
    // Without bases, any merged pull request of the branch counts, as before.
    expect(await only.ws.landedPr(ask)).toMatchObject({ ok: true, value: { number: 190 } });
    await expect(ws.landedPr({ ...ask, bases: ["-x"] })).rejects.toBeTruthy();
  });

  test("a failure is an answer, never a throw; no token or no GitHub asks nothing", async () => {
    const { ws, calls } = stub({ [list]: { status: 401, body: {} } });
    expect(await ws.landedPr(ask)).toMatchObject({ ok: false, reason: "auth" });
    expect(await ws.landedPr({ ...ask, token: null })).toMatchObject({ ok: false, reason: "no_token" });
    expect(await ws.landedPr({ ...ask, remoteUrl: "/srv/repo.git" })).toMatchObject({
      ok: false,
      reason: "not_github",
    });
    expect(calls).toHaveLength(1);
    await expect(ws.landedPr({ ...ask, branch: "-x" })).rejects.toBeTruthy();
    await expect(ws.landedPr({ ...ask, sha: "nope" })).rejects.toMatchObject({ code: "config" });
  });
});

describe("prPushTarget (#530)", () => {
  const open = { number: 7, state: "open" as const, merged: false, headRef: "polvo/fix-me", headRepo: "acme/app" };

  test("an open polvo/* branch of the folder's own repository is the target", () => {
    expect(prPushTarget(open, "Acme/App")).toEqual({ ok: true, branch: "polvo/fix-me" });
  });

  test.each([
    ["closed", { state: "closed" as const }, /closed pull request rule/],
    ["merged", { state: "closed" as const, merged: true }, /is merged.*closed pull request rule/],
    ["a fork's", { headRepo: "someone/app" }, /own repository rule/],
    ["no known repository", { headRepo: null }, /own repository rule/],
    ["not polvo/*", { headRef: "feature/x" }, /polvo\/\* rule/],
    ["the default branch", { headRef: "main" }, /polvo\/\* rule/],
    ["an agent/* branch", { headRef: "agent/x" }, /polvo\/\* rule/],
    ["a long name", { headRef: `polvo/${"a".repeat(60)}` }, /polvo\/\* rule/],
  ])("%s: refused, naming its rule", (_name, over, rule) => {
    const r = prPushTarget({ ...open, ...over }, "acme/app");
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.message).toMatch(rule);
  });
});
