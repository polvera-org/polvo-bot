// `GitHubControl` (contract §1) over the fake GitHub: token states, the cached check, repos,
// pauses, the ledger pages, today's counters and a manual re-run.
import { upsertGhRepo } from "@polvo/db/github";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createControl, GitHubOff, type GitHubControlService } from "../src/control.js";
import { finishReview, startReview } from "../src/review.js";
import {
  BOT,
  databaseAvailable,
  findingsMessage,
  openTestDb,
  REPO,
  sha,
  SKIP_MESSAGE,
  TOKEN,
  world,
  type TestDb,
  type World,
} from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const WRITE = [{ permission: "contents" as const, access: "write" as const }];

describe.skipIf(!available)("GitHubControl", () => {
  let db: TestDb;
  let w: World;
  let control: GitHubControlService;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });
  afterEach(async () => {
    await w?.close();
  });
  const setup = async (o: { token?: string | null } = {}) => {
    w = await world(db, o);
    control = createControl(new Map([[w.space.id, w.scope]]), w.scope.deps);
  };

  it("throws when the plugin is off in the space", async () => {
    await setup();
    const other = createControl(new Map(), w.scope.deps);
    await expect(other.connection(w.space, { needs: [] })).rejects.toBeInstanceOf(GitHubOff);
  });

  it("checks a pasted token before it is saved, and reports each state", async () => {
    await setup({ token: null });
    expect((await control.connection(w.space, { needs: [] })).status).toBe("missing");

    const bad = await control.checkCandidate(w.space, `github_pat_${"x".repeat(30)}`);
    expect(bad.dto([]).status).toBe("invalid");

    w.gh.state.tokens.github_pat_expired_000000000000000000 = { user: BOT, expiration: "2026-11-01 00:00:00 UTC" };
    expect((await control.checkCandidate(w.space, "github_pat_expired_000000000000000000")).dto([]).status).toBe("expired");

    w.gh.state.tokens.github_pat_soon_000000000000000000000 = { user: BOT, expiration: "2026-11-12 00:00:00 UTC" };
    expect((await control.checkCandidate(w.space, "github_pat_soon_000000000000000000000")).dto([]).status).toBe("expiring");

    const good = await control.checkCandidate(w.space, TOKEN);
    expect(good.dto([])).toMatchObject({ status: "ok", login: BOT.login, userId: BOT.id, tokenKind: "fine_grained" });
    w.secrets.set("token", TOKEN);
    await control.remember(w.space, good.checked);
    expect(await control.connection(w.space, { needs: [] })).toMatchObject({ status: "ok", login: BOT.login });
    expect(w.gh.state.requests.filter((r) => r.path === "/user")).toHaveLength(4); // cached, not re-checked

    await control.forget(w.space);
    w.secrets.delete("token");
    expect((await control.connection(w.space, { needs: [] })).status).toBe("missing");
  });

  it("check again probes CI on a connected repo and names a missing Actions read", async () => {
    await setup();
    await upsertGhRepo(w.space, REPO, {});
    w.gh.pull(REPO, { number: 1, sha: sha("a") });
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "none" };
    const dto = await control.connection(w.space, { needs: [], force: true });
    expect(dto.status).toBe("ok");
    // Not a broken connection: what the review loop lacks, with what to grant.
    expect(dto.loopMissing).toEqual([{ permission: "actions", access: "read" }]);
    expect(dto.fix).toBe("On GitHub, give the token Actions: Read, then check again.");
    expect(dto.scopes).toContainEqual({ permission: "actions", access: "none" });
    expect(w.gh.state.requests.some((r) => r.path === `/repos/${REPO}/actions/runs`)).toBe(true);
    // Fixed on GitHub: the next check says so.
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "read" };
    const again = await control.connection(w.space, { needs: [], force: true });
    expect(again.loopMissing).toEqual([]);
    expect(again.fix ?? "").not.toMatch(/then check again/);
  });

  it("learns from GitHub's refusals that the token cannot write, for Auto fix", async () => {
    await setup();
    w.gh.state.tokens[TOKEN]!.permissions = { issues: "read" };
    w.gh.pull(REPO, { number: 1, sha: sha("a") });
    await control.connection(w.space, { needs: [], force: true });
    // A refused label write tells the plugin what the token lacks.
    const { withApi } = await import("../src/scope.js");
    await withApi(w.scope, (api) => api.addLabels(REPO, 1, ["x"])).catch(() => undefined);
    const dto = await control.connection(w.space, { needs: [{ permission: "issues", access: "write" }] });
    expect(dto.status).toBe("insufficient_scopes");
    expect(dto.missing).toEqual([{ permission: "issues", access: "write" }]);
    expect((await control.connection(w.space, { needs: WRITE })).status).not.toBe("invalid");
  });

  it("lists repos, pauses one, pages the ledger, counts today and prepares a re-run", async () => {
    await setup();
    w.gh.repo("acme/docs", { private: true, push: false });
    w.gh.pull(REPO, { number: 1, sha: sha("a") });
    const repos = await control.repos(w.space);
    expect(repos.items.map((r) => r.fullName).sort()).toEqual(["acme/app", "acme/docs"]);
    expect(repos.items.find((r) => r.fullName === "acme/docs")).toMatchObject({ private: true, canPush: false });
    expect(await control.repo(w.space, "acme/nope")).toBeNull();

    expect(await control.setRepoPaused(w.space, REPO, true)).toMatchObject({ paused: true });
    expect((await control.repoStates(w.space)).get(REPO)?.paused).toBe(true);
    await control.setRepoPaused(w.space, REPO, false);

    w.fakes.runs.respond(() => ({ summary: findingsMessage([]) }));
    for (const n of [1, 2, 3]) {
      w.gh.pull(REPO, { number: n, sha: sha(String(n)) });
      const s = await startReview(w.scope, w.fakes.services, {
        repo: REPO,
        prNumber: n,
        headSha: null,
        agentId: "a1",
        harness: "claude",
        reviewsPerDay: 20,
        reviewsPerPr: 10,
        maxDiffLines: 3000,
        origin: { kind: "owner", userId: "o" },
        idempotencyKey: `k${n}`,
        allowDraft: true,
      });
      await finishReview(w.scope, w.fakes.services, s.row.id);
    }
    const page = await control.runs(w.space, { limit: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
    const rest = await control.runs(w.space, { limit: 2, cursor: page.nextCursor! });
    expect(rest.items).toHaveLength(1);
    expect(rest.nextCursor).toBeNull();
    expect(await control.run(w.space, page.items[0]!.id)).toMatchObject({ state: "posted", source: "tool" });

    const usage = await control.usage(w.space);
    expect(usage).toMatchObject({ day: "2026-11-10", daily: [{ repo: REPO, reviews: 3, fixes: 0 }], running: 0, queued: 0 });
    expect(usage.rateLimit?.limit).toBe(5000);

    const payload = await control.prepareRerun(w.space, REPO, 1);
    expect(payload).toMatchObject({ repo: REPO, prNumber: 1, headSha: sha("1"), event: "new_commit" });
  });
});
