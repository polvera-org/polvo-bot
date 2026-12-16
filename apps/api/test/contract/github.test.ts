// The GitHub screen's contract (§1, `docs/plans/health-github.contract.md`), live: the real GitHub
// plugin pointed at the fake GitHub (`POLVO_GITHUB_API_BASE`), driven by the web app's own client
// (`apps/web/src/api/github.ts`), every answer parsed with the shared schemas.
import { addMember, listAgents, listAudit, listMembers, schemaNameForSpace } from "@polvo/db";
import { getGhQuestions, getGhRun, insertGhQuestions, insertGhRun, listGhRuns, seeGhPr } from "@polvo/db/github";
import { startFakeGithub, type FakeGithub } from "@polvo/plugin-github/testing";
import {
  automationRunSchema,
  automationSchema,
  credentialSchema,
  githubAnswerResult,
  githubConnectionSchema,
  githubDismissResult,
  githubLimitsSchema,
  githubOverviewSchema,
  githubRepoListSchema,
  githubRepoSchema,
  githubRunPageSchema,
  githubRunSchema,
  GITHUB_NODE_TYPES,
  pluginDtoSchema,
  reviewListSchema,
} from "@polvo/shared";
import type { AutomationPatch, GithubConnectInput, GithubPauseInput, PluginPatchInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable, until } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface GithubClient {
  getGithubOverview(): Promise<unknown>;
  listGithubRepos(): Promise<unknown>;
  connectGithub(body: GithubConnectInput): Promise<unknown>;
  checkGithubConnection(): Promise<unknown>;
  disconnectGithub(): Promise<unknown>;
  pauseGithubRepo(fullName: string, body: GithubPauseInput): Promise<unknown>;
  pauseGithub(body: GithubPauseInput): Promise<unknown>;
  reviewGithubPullAgain(pull: { owner: string; repo: string; number: number; automationId?: string }): Promise<unknown>;
  canPretendGithubStates(): boolean;
}
interface PluginsClient {
  updatePlugin(id: string, body: PluginPatchInput): Promise<unknown>;
}
interface AutomationsClient {
  getAutomation(id: string): Promise<unknown>;
  updateAutomation(id: string, body: AutomationPatch): Promise<unknown>;
  getAutomationRun(runId: string): Promise<unknown>;
}

const BOT = { id: 1234567, login: "polvo-bot" };
const TOKEN = `github_pat_${"a".repeat(40)}`;
const SOON = `github_pat_${"s".repeat(40)}`;
const EXPIRED = `github_pat_${"e".repeat(40)}`;
const UNKNOWN = `github_pat_${"u".repeat(40)}`;
const APP = "acme/app";
const DOCS = "acme/docs";
const OLD = "acme/old";
// Never given an automation, so no poller runs on it: the dismiss test seeds its pull request by hand (#185).
const QUEUE = "acme/queue";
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
    gh.repo(QUEUE);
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
    // What the review loop lacks comes over the wire; nothing is known to be missing here.
    expect(ok.loopMissing).toEqual([]);
    const checked = githubConnectionSchema.parse(await web.checkGithubConnection());
    expect(checked.status).toBe("ok");

    expect(githubConnectionSchema.parse(await web.disconnectGithub()).status).toBe("missing");
    expect(githubConnectionSchema.parse(await web.connectGithub({ token: TOKEN })).status).toBe("ok");
  });

  it("repos: the token's repos, none running yet", async () => {
    const list = await repos();
    expect(list.items.map((r) => r.fullName)).toEqual([APP, DOCS, OLD, QUEUE]);
    expect(list.truncated).toBe(false);
    expect(list.items.find((r) => r.fullName === DOCS)).toMatchObject({ private: true, canPush: false });
    for (const r of list.items) expect(r).toMatchObject({ paused: false, automations: [] });
  });

  // #622/#623: connecting GitHub is a token and a repo list; the per-repo switches went with the
  // automations they installed.
  it("the switches are gone: no repo settings, no automation reset, no check suggestions; nothing is installed", async () => {
    expect((await m.c.call("PATCH", `/api/plugins/github/repos/${APP}`, { autoReview: true })).status).toBe(404);
    expect((await m.c.call("POST", `/api/plugins/github/repos/${APP}/automation/reset`, { discardEdits: true })).status).toBe(404);
    expect((await m.c.call("GET", `/api/plugins/github/repos/${APP}/check-suggestions`)).status).toBe(404);
    for (const r of (await repos()).items) {
      expect(r).not.toHaveProperty("settings");
      expect(r).not.toHaveProperty("view");
    }
    // Enabling the plugin, connecting (twice: earlier tests) and listing the repos installed nothing.
    const all = z.object({ items: z.array(automationSchema) }).parse((await m.c.call("GET", "/api/automations")).json).items;
    expect(all).toEqual([]);
    const bundled = (await m.c.call("GET", "/api/automations/bundled")).json as { items: { pluginId: string }[] };
    expect(bundled.items.filter((b) => b.pluginId === "github")).toEqual([]);
    const space = { id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) };
    expect(await listAgents(space)).toEqual([]);
  });

  /** An enabled automation of the owner's own whose GitHub trigger watches `repo`. */
  const watch = async (repo: string, name: string): Promise<string> => {
    const nodes = [
      { id: "pr", type: GITHUB_NODE_TYPES.pullRequest, kind: "trigger", label: "", config: { repo }, position: { x: 0, y: 0 } },
      { id: "tell", type: "core.send_message", kind: "action", label: "", config: { text: "A pull request." }, position: { x: 0, y: 0 } },
    ];
    const made = await m.c.call("POST", "/api/automations", { name, enabled: true, nodes, edges: [{ id: "e1", source: "pr", target: "tell" }] });
    expect(made.status).toBe(201);
    return automationSchema.parse(made.json).id;
  };

  it("pause: per repo and global", async () => {
    const paused = githubRepoSchema.parse(await web.pauseGithubRepo(APP, { paused: true }));
    expect(paused).toMatchObject({ paused: true, automations: [] });
    expect((await repoOf(APP)).paused).toBe(true);
    expect(githubRepoSchema.parse(await web.pauseGithubRepo(APP, { paused: false })).paused).toBe(false);

    expect(githubOverviewSchema.parse(await web.pauseGithub({ paused: true })).paused).toBe(true);
    expect(githubOverviewSchema.parse(await web.getGithubOverview()).paused).toBe(true);
    expect(githubOverviewSchema.parse(await web.pauseGithub({ paused: false })).paused).toBe(false);
  });

  it("runs, limits and a manual run", async () => {
    // The web app no longer lists runs (#625); the route stays for the plugin's other readers.
    const page = githubRunPageSchema.parse((await m.c.call("GET", "/api/plugins/github/runs")).json);
    expect(page.nextCursor).toBeNull();
    githubLimitsSchema.parse((await m.c.call("GET", "/api/plugins/github/limits")).json);
    expect((await m.c.call("GET", `/api/plugins/github/runs/${crypto.randomUUID()}`)).status).toBe(404);

    // No enabled automation on the repo: refused.
    expect((await m.c.call("POST", `/api/plugins/github/repos/${DOCS}/pulls/1/run`, {})).status).toBe(409);
    // A closed or missing PR: refused.
    expect((await m.c.call("POST", `/api/plugins/github/repos/${APP}/pulls/99/run`, {})).status).toBeGreaterThanOrEqual(404);

    const loop = await watch(APP, "My app review");
    gh.pull(APP, { number: 1, sha: "1".repeat(40), title: "Add a thing", user: { login: "dev", id: 42 }, head: { ref: "feat", sha: "1".repeat(40), repo: { full_name: APP } }, base: { ref: "main" } });
    // A member who does not own the space: refused before anything runs.
    const [spaceOwner] = (await listMembers(m.spaceId)).filter((x) => x.role === "owner");
    await addMember({ spaceId: m.spaceId, userId: spaceOwner!.userId, role: "member" });
    try {
      const member = await m.c.call("POST", `/api/plugins/github/repos/${APP}/pulls/1/run`, { note: "again" });
      expect(member.status).toBe(403);
      expect((member.json as { error: { message: string } }).error.message).toBe("Only the space's owner can run a review again.");
    } finally {
      await addMember({ spaceId: m.spaceId, userId: spaceOwner!.userId, role: "owner" });
    }
    try {
      const fired = await m.c.call("POST", `/api/plugins/github/repos/${APP}/pulls/1/run`, { note: "again" });
      expect(fired.status).toBe(201);
      // Its steps write no ledger row: nothing to show, but the run was fired.
      expect(z.array(githubRunSchema).parse(fired.json)).toEqual([]);
      const space = { id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) };
      const [audit] = await listAudit(space, { action: "github.rerun", limit: 1 });
      expect(audit).toMatchObject({ target: `${APP}#1`, detail: expect.objectContaining({ automationRunId: expect.any(String) }) });
    } finally {
      await automations.updateAutomation(loop, { enabled: false });
    }
  });

  it("answer a question in Polvo: the session, the options, once; a failed post on GitHub keeps the answer", async () => {
    // A question on PR #1 (seen by the manual run above) whose review is not readable: it has no
    // options, so any choice is refused and a note alone answers it. Its thread is not on GitHub.
    const space = { id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) };
    const id = crypto.randomUUID();
    await insertGhQuestions(space, [{ id, fullName: APP, prNumber: 1, reviewRunId: crypto.randomUUID(), findingIndex: 0 }]);
    const path = `/api/plugins/github/questions/${id}/answer`;
    // No session: refused before anything is read.
    const anon = await fetch(new URL(path, m.api), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ note: "x" }) });
    expect([401, 403]).toContain(anon.status);
    expect((await m.c.call("POST", path, {})).status).toBe(400);
    expect((await m.c.call("POST", path, { choice: "Valkey" })).status).toBe(400);
    expect((await m.c.call("POST", `/api/plugins/github/questions/${crypto.randomUUID()}/answer`, { note: "x" })).status).toBe(404);
    const first = await m.c.call("POST", path, { note: "Keep it in Postgres, @everyone." });
    expect(first.status).toBe(200);
    expect(githubAnswerResult.parse(first.json)).toMatchObject({ posted: false, message: expect.stringContaining("Saved in Polvo") });
    const [question] = await getGhQuestions(space, [id]);
    expect(question).toMatchObject({ state: "answered" });
    expect(JSON.parse(question!.answer!)).toEqual([{ author: "owner (in Polvo)", body: "Keep it in Postgres, @everyone." }]);
    // A double submit is a no-op.
    expect((await m.c.call("POST", path, { note: "Valkey after all." })).status).toBe(409);
    // Try again: still no thread on GitHub, still saved.
    const again = await m.c.call("POST", `${path}/post`);
    expect(again.status).toBe(200);
    expect(githubAnswerResult.parse(again.json).posted).toBe(false);
  });

  // #153: every waiting GitHub entry can be taken off the queue by the owner.
  it("dismiss a stopped run from the Review page: the owner only, audited, once, gone from the queue", async () => {
    const space = { id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) };
    const head = "3".repeat(40);
    gh.pull(QUEUE, { number: 3, sha: head, title: "Stop here", user: { login: "dev", id: 42 }, head: { ref: "stop", sha: head, repo: { full_name: QUEUE } }, base: { ref: "main" } });
    await seeGhPr(space, { fullName: QUEUE, number: 3, headSha: head, headRef: "stop", baseRef: "main", fromFork: false, draft: false, title: "Stop here", url: `https://github.com/${QUEUE}/pull/3`, authorLogin: "dev", labels: [] }, new Date());
    const failed = await insertGhRun(space, {
      kind: "review",
      state: "failed",
      reason: "harness_error",
      message: "That agent does not exist.",
      source: "automation",
      harness: "fake",
      fullName: QUEUE,
      prNumber: 3,
      prTitle: "Stop here",
      prUrl: `https://github.com/${QUEUE}/pull/3`,
      headSha: head,
      fromFork: false,
    });
    const queue = async () => reviewListSchema.parse((await m.c.call("GET", "/api/review")).json);
    // The manual run on acme/app#1 above may still be under way: its loop is in progress, then waits
    // on the owner once the run ends. Read the queue when nothing runs, so the count compares like with like.
    const live = (r: { state: string }) => r.state === "queued" || r.state === "running";
    await until(async () => !(await listGhRuns(space, { limit: 100 })).some(live), "GitHub runs to settle");
    const before = await queue();
    const entry = before.entries.find((e) => e.id === `github:${failed.id}`);
    expect(entry).toMatchObject({ kind: "github", state: "waiting", actions: ["retry", "dismiss", "open"], retry: { owner: "acme", repo: "queue", number: 3 } });

    const path = `/api/plugins/github/runs/${failed.id}/dismiss`;
    const anon = await fetch(new URL(path, m.api), { method: "POST" });
    expect([401, 403]).toContain(anon.status);
    // A member who does not own the space: refused, nothing changed.
    const [owner] = (await listMembers(m.spaceId)).filter((x) => x.role === "owner");
    await addMember({ spaceId: m.spaceId, userId: owner!.userId, role: "member" });
    try {
      const member = await m.c.call("POST", path);
      expect(member.status).toBe(403);
      expect((member.json as { error: { message: string } }).error.message).toBe("Only the space's owner can dismiss a review item.");
    } finally {
      await addMember({ spaceId: m.spaceId, userId: owner!.userId, role: "owner" });
    }
    expect((await getGhRun(space, failed.id))?.dismissedAt).toBeNull();

    expect((await m.c.call("POST", `/api/plugins/github/runs/${crypto.randomUUID()}/dismiss`)).status).toBe(404);
    expect((await m.c.call("POST", "/api/plugins/github/runs/not-a-uuid/dismiss")).status).toBe(400);

    const first = await m.c.call("POST", path);
    expect(first.status).toBe(200);
    expect(githubDismissResult.parse(first.json)).toEqual({ dismissed: true });
    const after = await queue();
    expect(after.entries.map((e) => e.id)).not.toContain(`github:${failed.id}`);
    // No other entry of the pull request takes its place.
    expect(after.entries.filter((e) => e.kind === "github" && e.url === `https://github.com/${QUEUE}/pull/3`)).toEqual([]);
    expect(after.count).toBe(before.count - 1);
    // The run keeps its history.
    expect(await getGhRun(space, failed.id)).toMatchObject({ state: "failed", reason: "harness_error", dismissedAt: expect.any(Date) });
    // Again: still dismissed, no error.
    const again = await m.c.call("POST", path);
    expect(again.status).toBe(200);
    expect(githubDismissResult.parse(again.json)).toEqual({ dismissed: true });
    const audits = await listAudit(space, { action: "github.run.dismiss", limit: 10 });
    expect(audits.map((a) => a.target)).toEqual([failed.id, failed.id]);
  });

  it("a manual run also fires an enabled custom automation that watches the repository", async () => {
    // Nothing watches acme/docs yet.
    expect((await m.c.call("POST", `/api/plugins/github/repos/${DOCS}/pulls/4/run`, {})).status).toBe(409);
    const id = await watch(DOCS, "My docs loop");
    try {
      expect((await repoOf(DOCS)).automations).toEqual([{ automationId: id, name: expect.any(String), href: `/automations/${id}` }]);
      const head = "4".repeat(40);
      gh.pull(DOCS, { number: 4, sha: head, title: "Docs", user: { login: "dev", id: 42 }, head: { ref: "docs", sha: head, repo: { full_name: DOCS } }, base: { ref: "main" } });
      const fired = await m.c.call("POST", `/api/plugins/github/repos/${DOCS}/pulls/4/run`, {});
      expect(fired.status).toBe(201);
      // It writes no ledger row of its own: nothing to show, but the run was fired.
      expect(z.array(githubRunSchema).parse(fired.json)).toEqual([]);
      const space = { id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) };
      const [audit] = await listAudit(space, { action: "github.rerun", limit: 1 });
      expect(audit).toMatchObject({ target: `${DOCS}#4`, detail: expect.objectContaining({ automationRunId: expect.any(String) }) });
    } finally {
      await automations.updateAutomation(id, { enabled: false });
    }
    // Switched off: refused again.
    expect((await m.c.call("POST", `/api/plugins/github/repos/${DOCS}/pulls/4/run`, {})).status).toBe(409);
  });

  it("Try again runs the automation whose run stopped, else the first that watches the repository", async () => {
    const ids = [await watch(APP, "My app loop"), await watch(APP, "My other app loop")];
    const first = [...ids].sort()[0]!;
    const space = { id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) };
    const head = "5".repeat(40);
    gh.pull(APP, { number: 5, sha: head, title: "Again", user: { login: "dev", id: 42 }, head: { ref: "again", sha: head, repo: { full_name: APP } }, base: { ref: "main" } });
    // Which automation the web client's "Try again" fired, read from its audited run.
    const fired = async (automationId?: string): Promise<string> => {
      await web.reviewGithubPullAgain({ owner: "acme", repo: "app", number: 5, ...(automationId ? { automationId } : {}) });
      const [audit] = await listAudit(space, { action: "github.rerun", limit: 1 });
      expect(audit).toMatchObject({ target: `${APP}#5` });
      const runId = (audit!.detail as { automationRunId: string | null }).automationRunId;
      expect(runId).toEqual(expect.any(String));
      return automationRunSchema.parse(await automations.getAutomationRun(runId!)).automationId;
    };
    try {
      expect((await repoOf(APP)).automations.map((o) => o.automationId)).toEqual([...ids].sort());
      // Each automation whose run stopped, whichever is listed first.
      for (const id of ids) expect(await fired(id)).toBe(id);
      // None named, or one that does not watch the repository: the first that watches it.
      expect(await fired()).toBe(first);
      expect(await fired(crypto.randomUUID())).toBe(first);
      // Switched off since it stopped: the other one.
      await automations.updateAutomation(first, { enabled: false });
      const other = ids.find((id) => id !== first)!;
      expect(await fired(first)).toBe(other);
      // Not an id at all: refused.
      expect((await m.c.call("POST", `/api/plugins/github/repos/${APP}/pulls/5/run`, { automationId: "nope" })).status).toBe(400);
    } finally {
      for (const id of ids) await automations.updateAutomation(id, { enabled: false });
    }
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

  describe("write routes are the space owner's: a plain member gets 403", () => {
    const writes: Array<[string, string, string, unknown, string]> = [
      ["POST", "/connection", "set the GitHub token", { token: TOKEN }, "connection"],
      ["DELETE", "/connection", "remove the GitHub token", undefined, "disconnect"],
      ["POST", `/repos/${APP}/pause`, "pause a repository", { paused: true }, "repo pause"],
      ["POST", "/pause", "pause GitHub", { paused: true }, "global pause"],
      ["POST", `/questions/${"1".repeat(8)}-1111-4111-8111-${"1".repeat(12)}/answer`, "answer a question", { note: "x" }, "answer"],
      ["POST", `/questions/${"1".repeat(8)}-1111-4111-8111-${"1".repeat(12)}/answer/post`, "post an answer again", undefined, "answer post"],
    ];
    for (const [method, path, what, body, name] of writes) {
      it(`${name}: refused for a member`, async () => {
        const [owner] = (await listMembers(m.spaceId)).filter((x) => x.role === "owner");
        await addMember({ spaceId: m.spaceId, userId: owner!.userId, role: "member" });
        try {
          const res = await m.c.call(method, `/api/plugins/github${path}`, body);
          expect(res.status).toBe(403);
          expect((res.json as { error: { message: string } }).error.message).toBe(`Only the space's owner can ${what}.`);
        } finally {
          await addMember({ spaceId: m.spaceId, userId: owner!.userId, role: "owner" });
        }
      });
    }

    // The plugins page's generic save reaches the same token and pause: a member is refused there too.
    it("PATCH /api/plugins/github: refused for a member, nothing saved; the owner still saves", async () => {
      const [owner] = (await listMembers(m.spaceId)).filter((x) => x.role === "owner");
      const before = githubOverviewSchema.parse(await web.getGithubOverview());
      expect(before).toMatchObject({ connection: { status: "ok", login: BOT.login }, paused: false });
      const plugin = async () => pluginDtoSchema.parse((await m.c.call("GET", "/api/plugins/github")).json);
      const { config } = (await plugin()).state;
      await addMember({ spaceId: m.spaceId, userId: owner!.userId, role: "member" });
      try {
        for (const body of [{ secrets: { token: UNKNOWN } }, { secrets: { token: "" } }, { config: { ...config, paused: true } }, { enabled: false }]) {
          const res = await m.c.call("PATCH", "/api/plugins/github", body);
          expect(res.status).toBe(403);
          expect((res.json as { error: { message: string } }).error.message).toBe("Only the space's owner can change the GitHub plugin's settings.");
        }
      } finally {
        await addMember({ spaceId: m.spaceId, userId: owner!.userId, role: "owner" });
      }
      const after = githubOverviewSchema.parse(await web.getGithubOverview());
      expect(after).toMatchObject({ connection: { status: "ok", login: BOT.login }, paused: false });
      expect((await plugin()).state).toMatchObject({ enabled: true, secretsSet: ["token"] });

      // The owner: the same save goes through, and is undone.
      expect((await m.c.call("PATCH", "/api/plugins/github", { config: { ...config, paused: true } })).status).toBe(200);
      expect(githubOverviewSchema.parse(await web.getGithubOverview()).paused).toBe(true);
      expect((await m.c.call("PATCH", "/api/plugins/github", { config: { ...config, paused: false } })).status).toBe(200);
      expect(githubOverviewSchema.parse(await web.getGithubOverview()).paused).toBe(false);
    });

    // Settings › Logins lists the same token: a member can neither replace, re-scope, rename nor delete it there.
    it("PATCH and DELETE /api/credentials/:id on the GitHub token: refused for a member, nothing changed", async () => {
      const [owner] = (await listMembers(m.spaceId)).filter((x) => x.role === "owner");
      const token = async () =>
        z.object({ items: z.array(credentialSchema) }).parse((await m.c.call("GET", "/api/credentials")).json).items.find((c) => c.pluginId === "github");
      const before = await token();
      expect(before).toBeDefined();
      const path = `/api/credentials/${before!.id}`;
      await addMember({ spaceId: m.spaceId, userId: owner!.userId, role: "member" });
      try {
        const writes: Array<[string, unknown]> = [
          ["PATCH", { secret: UNKNOWN }],
          ["PATCH", { allowedHosts: ["evil.example.com"] }],
          ["PATCH", { name: "Renamed" }],
          ["DELETE", undefined],
        ];
        for (const [method, body] of writes) {
          const res = await m.c.call(method, path, body);
          expect(res.status).toBe(403);
          expect((res.json as { error: { message: string } }).error.message).toBe("Only the space's owner can change the GitHub token.");
        }
        // An unknown login is still a 404, not a 403.
        expect((await m.c.call("DELETE", `/api/credentials/${crypto.randomUUID()}`)).status).toBe(404);
      } finally {
        await addMember({ spaceId: m.spaceId, userId: owner!.userId, role: "owner" });
      }
      const after = await token();
      expect(after).toMatchObject({ id: before!.id, name: before!.name, allowedHosts: before!.allowedHosts });
      const checked = githubConnectionSchema.parse(await web.checkGithubConnection());
      expect(checked).toMatchObject({ status: "ok", login: BOT.login });
    });
  });

  it("disconnect: the repo list refuses again; the automations stay", async () => {
    githubConnectionSchema.parse(await web.disconnectGithub());
    expect((await refusal(web.listGithubRepos())).status).toBe(409);
    const o = githubOverviewSchema.parse(await web.getGithubOverview());
    expect(o.connection.status).toBe("missing");
    const names = z.object({ items: z.array(automationSchema) }).parse((await m.c.call("GET", "/api/automations")).json).items.map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(["My app review", "My docs loop", "My app loop"]));
  });
});
