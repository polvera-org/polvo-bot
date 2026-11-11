// The GitHub screen's contract (§1, `docs/plans/health-github.contract.md`), live: the real GitHub
// plugin pointed at the fake GitHub (`POLVO_GITHUB_API_BASE`), driven by the web app's own client
// (`apps/web/src/api/github.ts`), every answer parsed with the shared schemas.
import { startFakeGithub, type FakeGithub } from "@polvo/plugin-github/testing";
import {
  automationSchema,
  githubConnectionSchema,
  githubLimitsSchema,
  githubOverviewSchema,
  githubRepoListSchema,
  githubRepoSchema,
  githubRunPageSchema,
  githubRunSchema,
  GITHUB_BUNDLE_KEYS,
} from "@polvo/shared";
import type { AutomationPatch, GithubConnectInput, GithubPauseInput, GithubRepoPatch, PluginPatchInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface GithubClient {
  getGithubOverview(): Promise<unknown>;
  listGithubRepos(): Promise<unknown>;
  listGithubRuns(cursor?: string, limit?: number): Promise<unknown>;
  connectGithub(body: GithubConnectInput): Promise<unknown>;
  checkGithubConnection(): Promise<unknown>;
  disconnectGithub(): Promise<unknown>;
  updateGithubRepo(fullName: string, patch: GithubRepoPatch): Promise<unknown>;
  pauseGithubRepo(fullName: string, body: GithubPauseInput): Promise<unknown>;
  pauseGithub(body: GithubPauseInput): Promise<unknown>;
  resetGithubAutomation(fullName: string): Promise<unknown>;
  canPretendGithubStates(): boolean;
}
interface PluginsClient {
  updatePlugin(id: string, body: PluginPatchInput): Promise<unknown>;
}
interface AutomationsClient {
  getAutomation(id: string): Promise<unknown>;
  updateAutomation(id: string, body: AutomationPatch): Promise<unknown>;
}

const BOT = { id: 1234567, login: "polvo-bot" };
const TOKEN = `github_pat_${"a".repeat(40)}`;
const SOON = `github_pat_${"s".repeat(40)}`;
const EXPIRED = `github_pat_${"e".repeat(40)}`;
const UNKNOWN = `github_pat_${"u".repeat(40)}`;
const APP = "acme/app";
const DOCS = "acme/docs";
const OLD = "acme/old";
const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");

describe.skipIf(!reachable)("github contract (web client against the composed server, real plugin, fake GitHub)", () => {
  let m: Manage;
  let gh: FakeGithub;
  let web: GithubClient;
  let automations: AutomationsClient;
  const repos = async () => githubRepoListSchema.parse(await web.listGithubRepos());
  const repoOf = async (name: string) => (await repos()).items.find((r) => r.fullName === name)!;

  beforeAll(async () => {
    gh = await startFakeGithub();
    gh.state.tokens[TOKEN] = { user: BOT };
    gh.state.tokens[SOON] = { user: BOT, expiration: day(3) };
    gh.state.tokens[EXPIRED] = { user: BOT, expiration: day(-2) };
    gh.repo(APP);
    gh.repo(DOCS, { private: true, push: false });
    gh.repo(OLD, { archived: true });
    m = await startManage({ mode: "fake", env: { POLVO_GITHUB_API_BASE: gh.url, POLVO_GITHUB_GIT_BASE: `${gh.url}/git` } });
    web = await m.web<GithubClient>("api/github.ts");
    automations = await m.web<AutomationsClient>("api/automations.ts");
    const plugins = await m.web<PluginsClient>("api/plugins.ts");
    await plugins.updatePlugin("github", { enabled: true });
  });
  afterAll(async () => {
    await m?.stop();
    await gh?.close();
  });

  it("before a token: missing, and the repo list refuses", async () => {
    expect(web.canPretendGithubStates()).toBe(false);
    const o = githubOverviewSchema.parse(await web.getGithubOverview());
    expect(o.connection.status).toBe("missing");
    expect(o.paused).toBe(false);
    expect((await refusal(web.listGithubRepos())).status).toBe(409);
  });

  it("connect: the format is checked first, then GitHub; nothing is saved on a refusal", async () => {
    const before = gh.state.requests.length;
    const format = await refusal(web.connectGithub({ token: "not-a-token" }));
    expect(format).toMatchObject({ status: 400, code: "validation_error" });
    expect(format.details).toMatchObject({ issues: [{ key: "token" }] });
    expect(gh.state.requests.length).toBe(before); // a bad format never reaches GitHub

    const bad = await refusal(web.connectGithub({ token: UNKNOWN }));
    expect(bad).toMatchObject({ status: 400, code: "validation_error" });
    expect(bad.details).toMatchObject({ issues: [{ key: "token", message: expect.stringMatching(/didn't accept/) }] });
    expect(githubOverviewSchema.parse(await web.getGithubOverview()).connection.status).toBe("missing");
  });

  it("connect: expired, expiring, then ok; check and disconnect", async () => {
    expect(githubConnectionSchema.parse(await web.connectGithub({ token: EXPIRED })).status).toBe("expired");
    expect((await refusal(web.listGithubRepos())).status).toBe(409);
    expect(githubConnectionSchema.parse(await web.connectGithub({ token: SOON })).status).toBe("expiring");
    const ok = githubConnectionSchema.parse(await web.connectGithub({ token: TOKEN }));
    expect(ok).toMatchObject({ status: "ok", login: BOT.login, userId: BOT.id, tokenKind: "fine_grained" });
    const checked = githubConnectionSchema.parse(await web.checkGithubConnection());
    expect(checked.status).toBe("ok");

    expect(githubConnectionSchema.parse(await web.disconnectGithub()).status).toBe("missing");
    expect(githubConnectionSchema.parse(await web.connectGithub({ token: TOKEN })).status).toBe("ok");
  });

  it("repos: the token's repos, none running yet", async () => {
    const list = await repos();
    expect(list.items.map((r) => r.fullName)).toEqual([APP, DOCS, OLD]);
    expect(list.truncated).toBe(false);
    expect(list.items.find((r) => r.fullName === DOCS)).toMatchObject({ private: true, canPush: false });
    for (const r of list.items) expect(r).toMatchObject({ view: "switches", automation: null, others: [] });
  });

  it("PATCH: install, re-parameterise, switch preset, switch off", async () => {
    const on = githubRepoSchema.parse(await web.updateGithubRepo(APP, { autoReview: true }));
    expect(on.settings).toMatchObject({ autoReview: true, autoFix: false });
    expect(on.automation).toMatchObject({ enabled: true, sourceKey: GITHUB_BUNDLE_KEYS.reviewPrs, custom: false });
    const reviewId = on.automation!.automationId;

    const tuned = githubRepoSchema.parse(await web.updateGithubRepo(APP, { reviewsPerDay: 7 }));
    expect(tuned.settings.reviewsPerDay).toBe(7);
    expect(tuned.automation!.automationId).toBe(reviewId); // the same instance, new parameters

    const fix = githubRepoSchema.parse(await web.updateGithubRepo(APP, { autoFix: true }));
    expect(fix.settings).toMatchObject({ autoReview: true, autoFix: true, reviewsPerDay: 7 });
    expect(fix.automation).toMatchObject({ enabled: true, sourceKey: GITHUB_BUNDLE_KEYS.reviewFixPrs });
    const old = automationSchema.parse(await automations.getAutomation(reviewId));
    expect(old.enabled).toBe(false);

    const back = githubRepoSchema.parse(await web.updateGithubRepo(APP, { autoFix: false }));
    expect(back.automation!.automationId).toBe(reviewId); // the review instance comes back, not a copy

    // The repo that has something running sorts first.
    expect((await repos()).items[0]!.fullName).toBe(APP);
    const overview = githubOverviewSchema.parse(await web.getGithubOverview());
    expect(overview.limits.repos.find((r) => r.repo === APP)).toMatchObject({ reviews: 0, reviewsPerDay: 7 });
  });

  it("PATCH: refuses Auto fix without push, Auto review on an archived repo, and an unseen repo", async () => {
    const noPush = await refusal(web.updateGithubRepo(DOCS, { autoReview: true, autoFix: true }));
    expect(noPush).toMatchObject({ status: 409 });
    expect(noPush.message).toMatch(/can't push/);
    expect((await repoOf(DOCS)).automation).toBeNull();

    const archived = await refusal(web.updateGithubRepo(OLD, { autoReview: true }));
    expect(archived.status).toBe(409);
    expect(archived.message).toMatch(/archived/);
    // Switching off an archived repo is allowed.
    expect(githubRepoSchema.parse(await web.updateGithubRepo(OLD, { autoReview: false })).automation).toBeNull();

    expect((await refusal(web.updateGithubRepo("acme/nope", { autoReview: true }))).status).toBe(404);
  });

  it("custom: an edited automation shows as custom, refuses the switches, and resets", async () => {
    const before = await repoOf(APP);
    const id = before.automation!.automationId;
    expect((await refusal(web.resetGithubAutomation(APP))).status).toBe(409); // nothing to reset yet

    await automations.updateAutomation(id, { description: "My own words." });
    const custom = await repoOf(APP);
    expect(custom).toMatchObject({ view: "custom", automation: { automationId: id, custom: true, href: `/automations/${id}` } });
    const refused = await refusal(web.updateGithubRepo(APP, { reviewsPerDay: 3 }));
    expect(refused.status).toBe(409);
    expect(refused.message).toMatch(/custom automation/);

    const reset = githubRepoSchema.parse(await web.resetGithubAutomation(APP));
    expect(reset).toMatchObject({ view: "switches", automation: { automationId: id, custom: false } });
    expect(reset.settings.reviewsPerDay).toBe(7); // the stored parameters survive the reset
  });

  it("pause: per repo and global", async () => {
    const paused = githubRepoSchema.parse(await web.pauseGithubRepo(APP, { paused: true }));
    expect(paused.settings.paused).toBe(true);
    expect(paused.automation?.enabled).toBe(true); // a pause does not switch the automation off
    expect((await repoOf(APP)).settings.paused).toBe(true);
    expect(githubRepoSchema.parse(await web.pauseGithubRepo(APP, { paused: false })).settings.paused).toBe(false);

    expect(githubOverviewSchema.parse(await web.pauseGithub({ paused: true })).paused).toBe(true);
    expect(githubOverviewSchema.parse(await web.getGithubOverview()).paused).toBe(true);
    expect(githubOverviewSchema.parse(await web.pauseGithub({ paused: false })).paused).toBe(false);
  });

  it("runs, limits and a manual run", async () => {
    const page = githubRunPageSchema.parse(await web.listGithubRuns());
    expect(page.nextCursor).toBeNull();
    githubLimitsSchema.parse((await m.c.call("GET", "/api/plugins/github/limits")).json);
    expect((await m.c.call("GET", `/api/plugins/github/runs/${crypto.randomUUID()}`)).status).toBe(404);

    // No enabled automation on the repo: refused.
    expect((await m.c.call("POST", `/api/plugins/github/repos/${DOCS}/pulls/1/run`, {})).status).toBe(409);
    // A closed or missing PR: refused.
    expect((await m.c.call("POST", `/api/plugins/github/repos/${APP}/pulls/99/run`, {})).status).toBeGreaterThanOrEqual(404);

    gh.pull(APP, { number: 1, sha: "1".repeat(40), title: "Add a thing", user: { login: "dev", id: 42 }, head: { ref: "feat", sha: "1".repeat(40), repo: { full_name: APP } }, base: { ref: "main" } });
    const fired = await m.c.call("POST", `/api/plugins/github/repos/${APP}/pulls/1/run`, { note: "again" });
    expect(fired.status).toBe(201);
    z.array(githubRunSchema).parse(fired.json);
  });

  it("a folder added from GitHub uses the token; one from elsewhere does not", async () => {
    const gh1 = (await m.c.call("POST", "/api/workspaces", { name: "app-from-github", source: { kind: "clone", url: `${gh.url}/git/${APP}.git` } })).json as { signedIn: boolean };
    expect(gh1.signedIn).toBe(true);
    const other = (await m.c.call("POST", "/api/workspaces", { name: "app-elsewhere", source: { kind: "clone", url: "https://example.com/acme/app.git" } })).json as { signedIn: boolean };
    expect(other.signedIn).toBe(false);
    // A removed folder frees its name.
    const named = (await m.c.call("POST", "/api/workspaces", { name: "reused", source: { kind: "clone", url: "https://example.com/acme/x.git" } })).json as { id: string };
    expect((await m.c.call("DELETE", `/api/workspaces/${named.id}`)).status).toBe(204);
    expect((await m.c.call("POST", "/api/workspaces", { name: "reused", source: { kind: "clone", url: "https://example.com/acme/x.git" } })).status).toBe(201);
    expect((await m.c.call("POST", "/api/workspaces", { name: "reused", source: { kind: "clone", url: "https://example.com/acme/x.git" } })).status).toBe(409);
  });

  it("disconnect: the repo list refuses again; the automations stay", async () => {
    githubConnectionSchema.parse(await web.disconnectGithub());
    expect((await refusal(web.listGithubRepos())).status).toBe(409);
    const o = githubOverviewSchema.parse(await web.getGithubOverview());
    expect(o.connection.status).toBe("missing");
    expect(o.limits.repos.map((r) => r.repo)).toContain(APP);
  });
});
