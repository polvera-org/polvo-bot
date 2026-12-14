// The GitHub screen's routes (contract §1, `docs/plans/health-github.contract.md`). What only the
// plugin knows (the token's account, GitHub's repo list, poll state, the ledger, the counters)
// comes through `GitHubControl`. The plugin installs no automation any more (#623): a repo lists
// the owner's own automations whose GitHub trigger watches it.
import type { AutomationView } from "@polvo/automations";
import { sleep } from "@polvo/base";
import { getPluginState } from "@polvo/db";
import { Audit, type SpaceRef } from "@polvo/kernel";
import {
  GITHUB_DEFAULT_CAPS,
  GITHUB_NODE_TYPES,
  GITHUB_OWNER_RE,
  GITHUB_PLUGIN_ID,
  GITHUB_REPO_RE,
  githubAnswerInput,
  githubAnswerResult,
  githubConnectInput,
  githubConnectionSchema,
  githubDismissResult,
  githubLimitsSchema,
  githubOverviewSchema,
  githubPauseInput,
  githubRepoListSchema,
  githubRepoSchema,
  githubRepoSettingsDefaults,
  githubRerunInput,
  githubRunListQuery,
  githubRunPageSchema,
  githubRunSchema,
  githubTokenProblem,
  type GithubLimitsDto,
  type GithubRepoAutomation,
  type GithubRepoDto,
  type GithubRunDto,
} from "@polvo/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import type { ApiDeps } from "../../deps.js";
import { requireSpaceOwner, spaceOf, userOf } from "../../http/context.js";
import { ApiError, conflict, invalid, notFound } from "../../http/errors.js";
import {
  GitHubControl,
  GitHubOff,
  NoToken,
  isGithubError,
  type GitHubControlService,
  type GithubSeenRepo,
  type InAppAnswer,
} from "../../plugins/registry.js";

const PLUGIN = GITHUB_PLUGIN_ID;
const repoParams = z.object({ owner: z.string().regex(GITHUB_OWNER_RE), repo: z.string().regex(GITHUB_REPO_RE) });
const prParams = repoParams.extend({ number: z.coerce.number().int().positive() });
const idParams = z.object({ id: z.uuid() });

/** GitHub's own failures as the API says them. */
function apiErrorOf(err: unknown): ApiError | null {
  if (err instanceof GitHubOff) return conflict(err.message);
  if (err instanceof NoToken) return conflict(err.message);
  if (!isGithubError(err)) return null;
  if (err.kind === "unauthorized") return conflict("GitHub refused the token. Check the connection.");
  if (err.kind === "rate_limited") return new ApiError("rate_limited", err.message);
  if (err.kind === "not_found") return notFound("That repository or pull request");
  if (err.kind === "network") return new ApiError("upstream_error", err.message);
  return new ApiError("upstream_error", err.message);
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw apiErrorOf(err) ?? err;
  }
}

function controlOf(deps: ApiDeps): GitHubControlService {
  const c = deps.kernel.services.maybe(GitHubControl);
  if (!c) throw new ApiError("service_unavailable", "The GitHub plugin is not loaded.");
  return c;
}

const fullNameOf = (p: { owner: string; repo: string }) => `${p.owner}/${p.repo}`;

/** An automation as the repo row links it: always the owner's own since #623. */
const linkOf = (a: AutomationView["automation"]): GithubRepoAutomation => ({
  automationId: a.id,
  name: a.name,
  enabled: a.enabled,
  sourceKey: null,
  custom: true,
  href: `/automations/${a.id}`,
});

/** Enabled automations whose GitHub trigger watches the repo, by id (a stable order). */
function watchersOf(all: AutomationView[], fullName: string): GithubRepoAutomation[] {
  return all
    .filter((v) => v.automation.enabled)
    .filter((v) => {
      const graph = v.automation.graph as { nodes?: { type?: string; config?: { repo?: unknown } }[] };
      return (graph.nodes ?? []).some((n) => n.type === GITHUB_NODE_TYPES.pullRequest && n.config?.repo === fullName);
    })
    .sort((a, b) => (a.automation.id < b.automation.id ? -1 : a.automation.id > b.automation.id ? 1 : 0))
    .map((v) => linkOf(v.automation));
}

interface RepoContext {
  all: AutomationView[];
  states: Awaited<ReturnType<GitHubControlService["repoStates"]>>;
}

/**
 * A repo as the screen lists it. The per-repo switches are gone with the automations they installed
 * (#623): until the screen drops them (#622), `view`, `settings` and `automation` say that nothing
 * is switched on, and the repo's own automations are `others`.
 */
function repoDto(seen: GithubSeenRepo, c: RepoContext): GithubRepoDto {
  const state = c.states.get(seen.fullName);
  return githubRepoSchema.parse({
    ...seen,
    view: "switches",
    settings: { ...githubRepoSettingsDefaults, paused: state?.paused ?? false },
    automation: null,
    others: watchersOf(c.all, seen.fullName),
    workspaceId: state?.workspaceId ?? null,
    lastPoll: state?.lastPoll ?? null,
    nextPollAt: state?.nextPollAt ?? null,
  });
}

async function repoContext(deps: ApiDeps, space: SpaceRef): Promise<RepoContext> {
  return {
    all: await deps.automations.list(space),
    states: await controlOf(deps).repoStates(space),
  };
}

async function limitsOf(deps: ApiDeps, space: SpaceRef): Promise<GithubLimitsDto> {
  const usage = await controlOf(deps).usage(space);
  const repos = new Set(usage.daily.map((d) => d.repo));
  return githubLimitsSchema.parse({
    day: usage.day,
    resetsAt: usage.resetsAt,
    running: usage.running,
    queued: usage.queued,
    rateLimit: usage.rateLimit,
    // The caps a review the tool starts is held to (`github_review_pr`); fixes only count what ran
    // before #623.
    repos: [...repos].sort().map((repo) => {
      const d = usage.daily.find((x) => x.repo === repo);
      return { repo, reviews: d?.reviews ?? 0, reviewsPerDay: GITHUB_DEFAULT_CAPS.reviewsPerDay, fixes: d?.fixes ?? 0, fixesPerDay: GITHUB_DEFAULT_CAPS.fixesPerDay };
    }),
  });
}

async function pluginConfig(req: FastifyRequest): Promise<Record<string, unknown>> {
  const row = await getPluginState(spaceOf(req), PLUGIN);
  return (row?.config as Record<string, unknown> | undefined) ?? {};
}

/** An answer given in Polvo, as the route answers it (github-loop design §5). */
function answered(a: InAppAnswer): { posted: boolean; message: string | null } {
  if (a.ok) return { posted: a.posted, message: a.message };
  if (a.code === "not_found") throw notFound(a.message);
  if (a.code === "invalid") throw invalid(a.message);
  throw conflict(a.message);
}

async function audit(deps: ApiDeps, req: FastifyRequest, action: string, target: string, detail: Record<string, unknown> = {}) {
  await deps.kernel.services.maybe(Audit)?.write(spaceOf(req), { actor: { kind: "owner", userId: userOf(req).id }, action, target, detail });
}

async function oneRepo(deps: ApiDeps, space: SpaceRef, fullName: string): Promise<GithubRepoDto> {
  const seen = await guarded(() => controlOf(deps).repo(space, fullName));
  if (!seen) throw notFound("That repository");
  return repoDto(seen, await repoContext(deps, space));
}

/** How long a manual run's answer waits for its ledger row, and how often it looks. */
const RERUN_WAIT = { ms: 5_000, stepMs: 250 };

/**
 * The ledger rows a manual run wrote. The automation's run starts in the background, so the answer
 * waits a short while for the review step's row: the caller then reads at once whether the review
 * started or was skipped again, and why (`state`, `message`). None in time: an empty list; the
 * run goes on and shows in the repository's runs.
 */
async function rerunRows(
  control: GitHubControlService,
  space: SpaceRef,
  q: { repo: string; pr: number; automationRunId: string },
): Promise<GithubRunDto[]> {
  const until = Date.now() + RERUN_WAIT.ms;
  for (;;) {
    const runs = await guarded(() => control.runs(space, { repo: q.repo, pr: q.pr, limit: 10 }));
    const mine = runs.items.filter((r) => r.links.automationRunId === q.automationRunId);
    if (mine.length > 0 || Date.now() >= until) return mine;
    await sleep(RERUN_WAIT.stepMs);
  }
}

export function githubRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps } = ctx;
  const base = "/api/plugins/github";

  const connection = async (space: SpaceRef, force = false) =>
    guarded(() => controlOf(deps).connection(space, { needs: [], force }));
  const overview = async (req: FastifyRequest) => {
    const space = spaceOf(req);
    return {
      connection: await connection(space),
      limits: await guarded(() => limitsOf(deps, space)),
      paused: (await pluginConfig(req)).paused === true,
    };
  };

  app.get(`${base}/overview`, { schema: { response: { 200: githubOverviewSchema } } }, (req) => overview(req));

  app.get(`${base}/connection`, { schema: { response: { 200: githubConnectionSchema } } }, (req) => connection(spaceOf(req)));

  app.post(`${base}/connection/check`, { schema: { response: { 200: githubConnectionSchema } } }, (req) => connection(spaceOf(req), true));

  // The body is checked here, not by the schema: a bad token gets the field's words (contract §1.1).
  app.post(`${base}/connection`, { schema: { body: z.unknown(), response: { 200: githubConnectionSchema } } }, async (req) => {
    await requireSpaceOwner(req, "Only the space's owner can set the GitHub token.");
    const space = spaceOf(req);
    const raw = (req.body as { token?: unknown } | null)?.token;
    const problem = githubTokenProblem(raw);
    if (problem) throw new ApiError("validation_error", "Check the token.", { issues: [{ key: "token", message: problem }] });
    const { token } = githubConnectInput.parse({ token: raw });
    const control = controlOf(deps);
    const checked = await guarded(() => control.checkCandidate(space, token));
    const dto = checked.dto([]);
    if (dto.status === "invalid")
      throw new ApiError("validation_error", "GitHub didn't accept the token.", {
        issues: [{ key: "token", message: "GitHub didn't accept this token. Copy it again, or make a new one." }],
      });
    const slot = await deps.credentials.setSlot(space, { pluginId: PLUGIN, slot: "token", secret: { type: "bearer", value: token }, label: "GitHub: Bot account token" });
    await deps.credentials.update(space, slot.id, { allowedHosts: control.hosts() });
    await guarded(() => control.remember(space, checked.checked));
    await audit(deps, req, "github.connect", "github", { login: dto.login, userId: dto.userId });
    return dto;
  });

  app.delete(`${base}/connection`, { schema: { response: { 200: githubConnectionSchema } } }, async (req) => {
    await requireSpaceOwner(req, "Only the space's owner can remove the GitHub token.");
    const space = spaceOf(req);
    await deps.credentials.clearSlot(space, PLUGIN, "token");
    await guarded(() => controlOf(deps).forget(space));
    await audit(deps, req, "github.disconnect", "github");
    return connection(space);
  });

  app.get(`${base}/repos`, { schema: { response: { 200: githubRepoListSchema } } }, async (req) => {
    const space = spaceOf(req);
    const conn = await connection(space);
    if (conn.status === "missing" || conn.status === "invalid" || conn.status === "expired") throw conflict(conn.message, { status: conn.status });
    const seen = await guarded(() => controlOf(deps).repos(space));
    const c = await repoContext(deps, space);
    const items = seen.items.map((r) => repoDto(r, c));
    // Repos with something running on them first, then by name (as the mock).
    const idle = (r: GithubRepoDto) => (r.automation || r.others.length > 0 ? 0 : 1);
    items.sort((a, b) => idle(a) - idle(b) || a.fullName.localeCompare(b.fullName));
    return { items, truncated: seen.truncated, fetchedAt: new Date().toISOString() };
  });

  app.post(`${base}/repos/:owner/:repo/pause`, { schema: { params: repoParams, body: githubPauseInput, response: { 200: githubRepoSchema } } }, async (req) => {
    await requireSpaceOwner(req, "Only the space's owner can pause a repository.");
    const space = spaceOf(req);
    const fullName = fullNameOf(req.params);
    await guarded(() => controlOf(deps).setRepoPaused(space, fullName, req.body.paused));
    await audit(deps, req, "github.repo.pause", fullName, { paused: req.body.paused });
    return oneRepo(deps, space, fullName);
  });

  app.post(`${base}/pause`, { schema: { body: githubPauseInput, response: { 200: githubOverviewSchema } } }, async (req) => {
    await requireSpaceOwner(req, "Only the space's owner can pause GitHub.");
    const space = spaceOf(req);
    controlOf(deps);
    await deps.kernel.reconfigure(space.id, PLUGIN, { ...(await pluginConfig(req)), paused: req.body.paused });
    await audit(deps, req, "github.pause", "github", { paused: req.body.paused });
    return overview(req);
  });

  app.post(
    `${base}/repos/:owner/:repo/pulls/:number/run`,
    { schema: { params: prParams, body: githubRerunInput.nullish(), response: { 201: z.array(githubRunSchema) } } },
    async (req, reply) => {
      await requireSpaceOwner(req, "Only the space's owner can run a review again.");
      const space = spaceOf(req);
      const fullName = fullNameOf(req.params);
      // The automation whose run stopped (a queue entry's `retry`) when it is on and watches the
      // repo; else the first enabled one that watches it.
      const watching = watchersOf(await deps.automations.list(space), fullName).map((o) => o.automationId);
      const asked = req.body?.automationId;
      const on = asked && watching.includes(asked) ? asked : watching[0];
      if (!on) throw conflict("No automation that is on watches this repository. Make one in Automations first.");
      const control = controlOf(deps);
      const payload = await guarded(() => control.prepareRerun(space, fullName, req.params.number));
      if (!payload) throw conflict("That pull request is not open.");
      const fired = await deps.automations.triggers.fire(space, on, {
        key: `manual:${fullName}#${payload.prNumber}@${payload.headSha}:${Date.now()}`,
        payload,
        triggerType: GITHUB_NODE_TYPES.pullRequest,
        onBusy: "refuse",
        overlap: "allow",
      });
      await audit(deps, req, "github.rerun", `${fullName}#${payload.prNumber}`, { sha: payload.headSha, automationRunId: fired?.run.id ?? null, note: req.body?.note ?? null });
      return reply.code(201).send(fired ? await rerunRows(control, space, { repo: fullName, pr: payload.prNumber, automationRunId: fired.run.id }) : []);
    },
  );

  app.get(`${base}/runs`, { schema: { querystring: githubRunListQuery, response: { 200: githubRunPageSchema } } }, async (req) => {
    const q = req.query;
    return guarded(() =>
      controlOf(deps).runs(spaceOf(req), { limit: q.limit, ...(q.repo ? { repo: q.repo } : {}), ...(q.pr ? { pr: q.pr } : {}), ...(q.cursor ? { cursor: q.cursor } : {}) }),
    );
  });

  app.get(`${base}/runs/:id`, { schema: { params: idParams, response: { 200: githubRunSchema } } }, async (req) => {
    const run = await guarded(() => controlOf(deps).run(spaceOf(req), req.params.id));
    if (!run) throw notFound("That run");
    return run;
  });

  // The owner takes a GitHub entry off the Review page (#153): the run is kept, marked dismissed; a
  // new run on the pull request shows again. Dismissing twice answers the same.
  app.post(
    `${base}/runs/:id/dismiss`,
    { schema: { params: idParams, response: { 200: githubDismissResult } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can dismiss a review item.");
      const ok = await guarded(() => controlOf(deps).dismissRun(spaceOf(req), req.params.id));
      if (!ok) throw notFound("That run");
      await audit(deps, req, "github.run.dismiss", req.params.id);
      return { dismissed: true };
    },
  );

  // The owner answers a bot's question on the Review page (github-loop design §5). Recorded once:
  // a second answer, or one after the thread was resolved on GitHub, is a 409.
  app.post(
    `${base}/questions/:id/answer`,
    { schema: { params: idParams, body: githubAnswerInput, response: { 200: githubAnswerResult } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can answer a question.");
      const out = answered(await guarded(() => controlOf(deps).answerQuestion(spaceOf(req), req.params.id, req.body)));
      await audit(deps, req, "github.question.answer", req.params.id, { choice: req.body.choice ?? null, note: !!req.body.note, posted: out.posted });
      return out;
    },
  );

  // Posts an answer given in Polvo on GitHub again, after its first post failed ("Try again").
  app.post(
    `${base}/questions/:id/answer/post`,
    { schema: { params: idParams, response: { 200: githubAnswerResult } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can post an answer again.");
      const out = answered(await guarded(() => controlOf(deps).repostAnswer(spaceOf(req), req.params.id)));
      await audit(deps, req, "github.question.answer.post", req.params.id, { posted: out.posted });
      return out;
    },
  );

  app.get(`${base}/limits`, { schema: { response: { 200: githubLimitsSchema } } }, (req) => guarded(() => limitsOf(deps, spaceOf(req))));
}
