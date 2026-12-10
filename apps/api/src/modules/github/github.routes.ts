// The GitHub screen's routes (contract §1, `docs/plans/health-github.contract.md`). What only the
// plugin knows (the token's account, GitHub's repo list, poll state, the ledger, the counters)
// comes through `GitHubControl`; the per-repo switches are a view onto the managed automations,
// installed per repo through `deps.automations` (G10). Three managed automations, one per fix mode:
// review only, "Fix small things" and "Review and fix issues" (github-autofix design §2.3); at most
// one is enabled per repo. What the settings must ask GitHub (answerers' ids, check suggestions)
// comes through `GitHubLookup`.
import type { Automations, AutomationView, InstanceView } from "@polvo/automations";
import { sleep } from "@polvo/base";
import { getPluginState } from "@polvo/db";
import { Audit, type SpaceRef } from "@polvo/kernel";
import {
  applyGithubRepoPatch,
  GITHUB_BUNDLE_KEYS,
  GITHUB_NODE_TYPES,
  GITHUB_OWNER_RE,
  GITHUB_PLUGIN_ID,
  GITHUB_REPO_RE,
  githubAnswerInput,
  githubAnswerResult,
  githubAutomationResetInput,
  githubCheckSuggestionsSchema,
  githubConnectInput,
  githubConnectionSchema,
  githubDismissResult,
  githubLimitsSchema,
  githubOverviewSchema,
  githubPauseInput,
  githubRepoListSchema,
  githubRepoPatch,
  githubRepoSchema,
  githubRepoSettingsDefaults,
  githubRepoSettingsSchema,
  githubRerunInput,
  githubRunListQuery,
  githubRunPageSchema,
  githubRunSchema,
  githubTokenProblem,
  paramsOf,
  presetOf,
  type GithubAnswerer,
  type GithubFixMode,
  type GithubLimitsDto,
  type GithubPreset,
  type GithubRepoAutomation,
  type GithubRepoDto,
  type GithubRepoSettings,
  type GithubRunDto,
  type GithubScope,
} from "@polvo/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import { creatorOf } from "../../agent-autonomy.js";
import type { AgentCreator } from "../../agent-autonomy.js";
import type { RouteContext, ZApp } from "../../app.js";
import type { ApiDeps } from "../../deps.js";
import { requireSpaceOwner, spaceOf, userOf } from "../../http/context.js";
import { ApiError, SETTINGS_ISSUES_MESSAGE, conflict, invalid, notFound } from "../../http/errors.js";
import {
  GitHubControl,
  GitHubLookup,
  GitHubOff,
  NoToken,
  isGithubError,
  type GitHubControlService,
  type GitHubLookupService,
  type GithubSeenRepo,
  type InAppAnswer,
} from "../../plugins/registry.js";

const PLUGIN = GITHUB_PLUGIN_ID;
const KEYS = [GITHUB_BUNDLE_KEYS.reviewPrs, GITHUB_BUNDLE_KEYS.reviewFixPrs, GITHUB_BUNDLE_KEYS.reviewResolvePrs] as const;
type ManagedKey = (typeof KEYS)[number];
/** The fix mode each managed automation is. */
const FIX_MODE_OF: Record<ManagedKey, GithubFixMode> = {
  [GITHUB_BUNDLE_KEYS.reviewPrs]: "off",
  [GITHUB_BUNDLE_KEYS.reviewFixPrs]: "small",
  [GITHUB_BUNDLE_KEYS.reviewResolvePrs]: "all",
};
/** The managed automation a preset enables. `none`: none. */
const KEY_OF: Record<GithubPreset, ManagedKey | null> = {
  none: null,
  review: GITHUB_BUNDLE_KEYS.reviewPrs,
  review_fix: GITHUB_BUNDLE_KEYS.reviewFixPrs,
  review_resolve: GITHUB_BUNDLE_KEYS.reviewResolvePrs,
};
/** The automations that may open fix PRs, so the token needs Contents: write. */
const FIXERS: readonly ManagedKey[] = [GITHUB_BUNDLE_KEYS.reviewFixPrs, GITHUB_BUNDLE_KEYS.reviewResolvePrs];
const CUSTOM =
  "This repository runs a custom automation. Edit it in Automations, or reset it.";
const ARCHIVED = "This repository is archived on GitHub, so nothing can run on it.";
const NO_PUSH =
  "polvo-bot can't push to this repository, so it can't open fix PRs. On GitHub, give the token Contents: Read and write, and the bot write access to the repository.";
const NO_EDITS = "This repository's automation has no edits to reset.";
const NO_CHECKS =
  "Review and fix issues needs at least one check: polvo runs the checks before a fix goes out. Add the commands under Checks first.";
const WRITE_CONTENTS: GithubScope[] = [{ permission: "contents", access: "write" }];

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

function lookupOf(deps: ApiDeps): GitHubLookupService {
  const l = deps.kernel.services.maybe(GitHubLookup);
  if (!l) throw new ApiError("service_unavailable", "The GitHub plugin is not loaded.");
  return l;
}

/**
 * The answerers' logins as saved: numeric ids from GitHub. A login already saved keeps its id (it
 * was resolved when first saved, and is matched by id since); the others are asked of GitHub. One
 * GitHub does not know is a field error and nothing is saved.
 */
async function answerersOf(deps: ApiDeps, space: SpaceRef, saved: GithubAnswerer[], logins: string[]): Promise<GithubAnswerer[]> {
  const unique = [...new Map(logins.map((l) => [l.toLowerCase(), l])).values()];
  const known = new Map(saved.map((a) => [a.login.toLowerCase(), a]));
  const ask = unique.filter((l) => !known.has(l.toLowerCase()));
  const found = ask.length ? await guarded(() => lookupOf(deps).users(space, ask)) : new Map<string, GithubAnswerer | null>();
  const unknown = ask.filter((l) => !found.get(l));
  if (unknown.length)
    throw new ApiError("validation_error", "Check who may answer.", {
      issues: [
        {
          key: "answerers",
          message: `GitHub has no user called ${unknown.join(", ")}. Check the spelling.`,
        },
      ],
    });
  const out = unique.map((l) => known.get(l.toLowerCase()) ?? found.get(l)!);
  return [...new Map(out.map((a) => [a.id, a])).values()];
}

const fullNameOf = (p: { owner: string; repo: string }) => `${p.owner}/${p.repo}`;
const isManagedKey = (k: string | null): k is ManagedKey => KEYS.includes(k as ManagedKey);

/** The managed instances of every repo, by repo. */
async function managedByRepo(a: Automations, space: SpaceRef): Promise<Map<string, InstanceView[]>> {
  const all = await a.listInstances(space, { pluginId: PLUGIN });
  const out = new Map<string, InstanceView[]>();
  for (const v of all.filter((i) => isManagedKey(i.automation.sourceKey)))
    out.set(v.instance, [...(out.get(v.instance) ?? []), v]);
  return out;
}

/** The instance the row shows: the enabled one, else the most recently changed. */
function relevantOf(list: InstanceView[]): InstanceView | null {
  const on = list.find((v) => v.automation.enabled);
  if (on) return on;
  return [...list].sort((a, b) => b.automation.updatedAt.getTime() - a.automation.updatedAt.getTime())[0] ?? null;
}

function linkOf(a: AutomationView["automation"], custom: boolean): GithubRepoAutomation {
  return {
    automationId: a.id,
    name: a.name,
    enabled: a.enabled,
    sourceKey: isManagedKey(a.sourceKey) ? a.sourceKey : null,
    custom,
    href: `/automations/${a.id}`,
  };
}

function settingsOf(list: InstanceView[], paused: boolean): GithubRepoSettings {
  const rel = relevantOf(list);
  const stored = githubRepoSettingsSchema.partial().safeParse(rel?.params ?? {});
  const on = list.find((v) => v.automation.enabled);
  const fixMode = on && isManagedKey(on.automation.sourceKey) ? FIX_MODE_OF[on.automation.sourceKey] : "off";
  // Other presets store `landFixes: "never"`; the owner's choice lives on the resolve automation,
  // so it survives switching off and back (design §2.2).
  const resolve = list.find((v) => v.automation.sourceKey === GITHUB_BUNDLE_KEYS.reviewResolvePrs);
  const landFixes = githubRepoSettingsSchema.shape.landFixes.safeParse(resolve?.params?.landFixes);
  return {
    ...githubRepoSettingsDefaults,
    ...(stored.success ? stored.data : {}),
    ...(landFixes.success ? { landFixes: landFixes.data } : {}),
    autoReview: !!on,
    autoFix: fixMode !== "off",
    fixMode,
    paused,
  };
}

/** Enabled automations not managed here whose GitHub trigger watches the repo, by id (a stable order). */
function othersOf(all: AutomationView[], fullName: string): GithubRepoAutomation[] {
  return all
    .filter((v) => v.automation.enabled && !(v.automation.sourcePlugin === PLUGIN && v.automation.sourceInstance))
    .filter((v) => {
      const graph = v.automation.graph as { nodes?: { type?: string; config?: { repo?: unknown } }[] };
      return (graph.nodes ?? []).some((n) => n.type === GITHUB_NODE_TYPES.pullRequest && n.config?.repo === fullName);
    })
    .sort((a, b) => (a.automation.id < b.automation.id ? -1 : a.automation.id > b.automation.id ? 1 : 0))
    .map((v) => linkOf(v.automation, true));
}

interface RepoContext {
  managed: Map<string, InstanceView[]>;
  all: AutomationView[];
  states: Awaited<ReturnType<GitHubControlService["repoStates"]>>;
}

function repoDto(seen: GithubSeenRepo, c: RepoContext): GithubRepoDto {
  const list = c.managed.get(seen.fullName) ?? [];
  const rel = relevantOf(list);
  const state = c.states.get(seen.fullName);
  const custom = rel?.customised ?? false;
  return githubRepoSchema.parse({
    ...seen,
    view: custom ? "custom" : "switches",
    settings: settingsOf(list, state?.paused ?? false),
    automation: rel && (rel.automation.enabled || custom) ? linkOf(rel.automation, custom) : null,
    others: othersOf(c.all, seen.fullName),
    workspaceId: state?.workspaceId ?? null,
    lastPoll: state?.lastPoll ?? null,
    nextPollAt: state?.nextPollAt ?? null,
  });
}

async function repoContext(deps: ApiDeps, space: SpaceRef): Promise<RepoContext> {
  return {
    managed: await managedByRepo(deps.automations, space),
    all: await deps.automations.list(space),
    states: await controlOf(deps).repoStates(space),
  };
}

/** What enabled automations need of the token: `contents: write` once a fix is possible. */
async function needsOf(deps: ApiDeps, space: SpaceRef): Promise<GithubScope[]> {
  const all = await deps.automations.listInstances(space, { pluginId: PLUGIN });
  const fixing = all.some((v) => v.automation.enabled && FIXERS.includes(v.automation.sourceKey as ManagedKey));
  return fixing ? WRITE_CONTENTS : [];
}

async function limitsOf(deps: ApiDeps, space: SpaceRef): Promise<GithubLimitsDto> {
  const usage = await controlOf(deps).usage(space);
  const managed = await managedByRepo(deps.automations, space);
  const repos = new Set([...usage.daily.map((d) => d.repo), ...[...managed].filter(([, l]) => l.some((v) => v.automation.enabled)).map(([r]) => r)]);
  return githubLimitsSchema.parse({
    day: usage.day,
    resetsAt: usage.resetsAt,
    running: usage.running,
    queued: usage.queued,
    rateLimit: usage.rateLimit,
    repos: [...repos].sort().map((repo) => {
      const s = settingsOf(managed.get(repo) ?? [], false);
      const d = usage.daily.find((x) => x.repo === repo);
      return { repo, reviews: d?.reviews ?? 0, reviewsPerDay: s.reviewsPerDay, fixes: d?.fixes ?? 0, fixesPerDay: s.fixesPerDay };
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

/**
 * Switches a repo's managed automations to `next` (contract §1.2). The one to switch on is
 * installed or re-rendered first: when that refuses (its agents were deleted, #100), the repo is
 * left as it was.
 */
async function applySwitches(deps: ApiDeps, space: SpaceRef, fullName: string, next: GithubRepoSettings, by: AgentCreator): Promise<void> {
  const a = deps.automations;
  const params = paramsOf(fullName, next);
  const want = KEY_OF[presetOf(next)];
  const list = (await managedByRepo(a, space)).get(fullName) ?? [];
  let target = want ? (list.find((v) => v.automation.sourceKey === want) ?? null) : null;
  if (want && !target) target = await a.installInstance(space, { pluginId: PLUGIN, key: want, instance: fullName, params, by });
  else if (target && JSON.stringify(target.params) !== JSON.stringify(params)) target = await a.updateInstanceParams(space, target.automation.id, params, { by });
  for (const v of list.filter((x) => x.automation.enabled && x.automation.sourceKey !== want))
    await a.setEnabled(space, v.automation.id, false);
  if (target && !target.automation.enabled) await a.setEnabled(space, target.automation.id, true);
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
    guarded(async () => controlOf(deps).connection(space, { needs: await needsOf(deps, space), force }));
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
    const needs = await needsOf(deps, space);
    const dto = checked.dto(needs);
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

  app.patch(`${base}/repos/:owner/:repo`, { schema: { params: repoParams, body: githubRepoPatch, response: { 200: githubRepoSchema } } }, async (req) => {
    await requireSpaceOwner(req, "Only the space's owner can change a repository's settings.");
    const space = spaceOf(req);
    const fullName = fullNameOf(req.params);
    const current = await oneRepo(deps, space, fullName);
    if (current.view === "custom") throw conflict(CUSTOM);
    // The program a repo's runs use must be one that is on here and does untrusted runs (the engine
    // refuses any other when a run starts): said at save time, on the field.
    if (req.body.harness !== undefined) {
      const harness = req.body.harness;
      const found = deps.kernel.registry(space.id).harnesses().find((h) => h.value.id === harness);
      if (found?.value.capabilities.untrusted !== true)
        throw new ApiError("validation_error", SETTINGS_ISSUES_MESSAGE, {
          issues: [
            {
              key: "harness",
              message: found
                ? `${found.value.name} cannot run GitHub reviews: it has no mode for code polvo does not trust.`
                : "That program is not switched on in this space. Pick one of the listed ones.",
            },
          ],
        });
    }
    const next = applyGithubRepoPatch(current.settings, req.body);
    if (req.body.answerers !== undefined) next.answerers = await answerersOf(deps, space, current.settings.answerers, req.body.answerers);
    // Switching off stays possible on an archived repo; switching on is not.
    if (current.archived && next.autoReview) throw conflict(ARCHIVED);
    // "Review and fix issues" fixes only with checks declared (the owner's decision); in development
    // mode they are declared but do not run, and its fixes open as drafts.
    if (next.fixMode === "all" && next.checks.length === 0) throw conflict(NO_CHECKS);
    if (next.autoFix) {
      if (!current.canPush) throw conflict(NO_PUSH);
      const conn = await guarded(() => controlOf(deps).connection(space, { needs: WRITE_CONTENTS }));
      if (conn.status === "insufficient_scopes") throw conflict(NO_PUSH, { fix: conn.fix });
    }
    await applySwitches(deps, space, fullName, next, await creatorOf(req));
    await audit(deps, req, "github.repo.update", fullName, { preset: presetOf(next), patch: req.body });
    return oneRepo(deps, space, fullName);
  });

  app.get(
    `${base}/repos/:owner/:repo/check-suggestions`,
    { schema: { params: repoParams, response: { 200: githubCheckSuggestionsSchema } } },
    async (req) => ({ commands: await guarded(() => lookupOf(deps).checkSuggestions(spaceOf(req), fullNameOf(req.params))) }),
  );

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
    `${base}/repos/:owner/:repo/automation/reset`,
    { schema: { params: repoParams, body: githubAutomationResetInput, response: { 200: githubRepoSchema } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can reset a repository's automation.");
      const space = spaceOf(req);
      const fullName = fullNameOf(req.params);
      const rel = relevantOf((await managedByRepo(deps.automations, space)).get(fullName) ?? []);
      if (!rel?.customised) throw conflict(NO_EDITS);
      await deps.automations.resetInstance(space, rel.automation.id, { by: await creatorOf(req) });
      await audit(deps, req, "github.automation.reset", fullName, { automationId: rel.automation.id });
      return oneRepo(deps, space, fullName);
    },
  );

  app.post(
    `${base}/repos/:owner/:repo/pulls/:number/run`,
    { schema: { params: prParams, body: githubRerunInput.nullish(), response: { 201: z.array(githubRunSchema) } } },
    async (req, reply) => {
      await requireSpaceOwner(req, "Only the space's owner can run a review again.");
      const space = spaceOf(req);
      const fullName = fullNameOf(req.params);
      // The automation whose run stopped (a queue entry's `retry`) when it is on and watches the
      // repo; else the managed automation when it is on, else an enabled custom one that watches it.
      const managed = ((await managedByRepo(deps.automations, space)).get(fullName) ?? []).filter((v) => v.automation.enabled).map((v) => v.automation.id);
      const custom = othersOf(await deps.automations.list(space), fullName).map((o) => o.automationId);
      const asked = req.body?.automationId;
      const on = asked && (managed.includes(asked) || custom.includes(asked)) ? asked : (managed[0] ?? custom[0]);
      if (!on) throw conflict("Switch on Auto review for this repository first.");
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
