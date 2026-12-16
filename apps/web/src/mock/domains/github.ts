import {
  GITHUB_DEFAULT_CAPS,
  GITHUB_NODE_TYPES,
  GITHUB_PLUGIN_ID,
  githubAnswerInput,
  githubConnectInput,
  githubPauseInput,
  githubRunListQuery,
  githubTokenProblem,
  isTerminalGithubRunState,
  type GithubAnswerResult,
  type GithubConnectionDto,
  type GithubDismissResult,
  type GithubLimitsDto,
  type GithubOverviewDto,
  type GithubRepoAutomation,
  type GithubRepoDto,
  type GithubRunDto,
} from "@polvo/shared";

import {
  buildScenario,
  connectionFor,
  isGithubScenario,
  type GhRepoRow,
  type GhStateRow,
  type GithubScenario,
} from "../fixtures/github";
import { defaultRuntime, type PluginRuntimeRow } from "../fixtures/plugins";
import {
  GITHUB_QUEUE_SPACE,
  githubQueueEntries,
  githubReviewAgain,
  isDismissableGithubEntry,
} from "../fixtures/githubQueue";
import { conflict, HttpError, invalid, notFound, parse, route, type MockContext } from "../http";
import { T, type AutomationRow, type AutomationRunRow } from "../types";
import { enabledPlugins } from "./plugins";
import { inSpace } from "./util";

/**
 * The GitHub plugin's routes (contract §1, `docs/plans/health-github.contract.md`), under the
 * same paths as the real API without `/api`. A space's state is built from a scenario the first
 * time it is read (`fixtures/github.ts`) and kept in the `githubState` table. The scenario lives
 * on the plugin's runtime row, so "Demo states" (`POST /plugins/github/demo`) switches it.
 */

const STATE = "githubState";
/** Questions of the review queue answered here (`fixtures/githubQueue.ts`), by id. */
const ANSWERED = "githubAnswered";
/** Entries of the review queue run again ("Try again"), by the entry's id. */
const REVIEWING = "githubReviewing";
/** Entries of the review queue dismissed here, by the entry's id. */
const DISMISSED = "githubDismissed";
const RUNTIME = "pluginRuntime";
const BASE = "/plugins/github";

function runtime(ctx: MockContext): PluginRuntimeRow {
  const table = ctx.db.table<PluginRuntimeRow>(RUNTIME);
  const key = `${ctx.space()}:${GITHUB_PLUGIN_ID}`;
  return table.get(key) ?? table.insert(defaultRuntime(ctx.space(), GITHUB_PLUGIN_ID));
}

function setScenario(ctx: MockContext, scenario: GithubScenario, hasToken: boolean) {
  const rt = runtime(ctx);
  const rest = rt.secretsSet.filter((s) => s !== "token");
  ctx.db.table<PluginRuntimeRow>(RUNTIME).update(rt.id, {
    scenario,
    secretsSet: hasToken ? [...rest, "token"] : rest,
    checkedAt: ctx.now(),
  });
}

/** Puts a freshly built scenario in the store, taking out what the previous one put there. */
function rebuild(
  ctx: MockContext,
  scenario: GithubScenario,
  old: GhStateRow | undefined,
  fresh = false,
) {
  const automations = ctx.db.table<AutomationRow>(T.automations);
  const runs = ctx.db.table<AutomationRunRow>(T.automationRuns);
  if (old) {
    for (const id of old.automationIds) automations.remove(id);
    for (const id of old.automationRunIds) runs.remove(id);
  }
  const b = buildScenario(ctx.space(), scenario, { now: Date.parse(ctx.now()), uuid: ctx.uuid, fresh });
  for (const a of b.automations) automations.insert(a);
  for (const r of b.automationRuns) runs.insert(r);
  return ctx.db.table<GhStateRow>(STATE).insert(b.state);
}

/** The space's state, after the plugin check; built (again) when the scenario changed. */
function load(ctx: MockContext): GhStateRow {
  if (!enabledPlugins(ctx).has(GITHUB_PLUGIN_ID)) throw conflict("Switch on the GitHub plugin first.");
  const rt = runtime(ctx);
  const scenario: GithubScenario = isGithubScenario(rt.scenario) ? rt.scenario : "no_token";
  const row = ctx.db.table<GhStateRow>(STATE).get(ctx.space());
  const state = row && row.scenario === scenario ? row : rebuild(ctx, scenario, row);
  progress(ctx, state);
  return state;
}

const save = (ctx: MockContext, state: GhStateRow) =>
  ctx.db.table<GhStateRow>(STATE).insert({ ...state });

/**
 * Runs in flight move on by the clock (contract §9): a queued review starts after about 3 s and
 * is posted after about 8 s; a running one is posted about 6 s after the scenario was built.
 */
function progress(ctx: MockContext, state: GhStateRow) {
  const now = Date.parse(ctx.now());
  let changed = false;
  const since = Date.parse(state.builtAt);
  state.runs = state.runs.map((r) => {
    if (isTerminalGithubRunState(r.state)) return r;
    const startAt = r.state === "queued" ? since + 3_000 : Date.parse(r.startedAt ?? r.createdAt);
    const doneAt = r.state === "queued" ? since + 8_000 : since + 6_000;
    if (now >= doneAt) {
      changed = true;
      return {
        ...r,
        state: "posted",
        message: "Looks good. Nothing to add.",
        startedAt: r.startedAt ?? new Date(startAt).toISOString(),
        finishedAt: new Date(doneAt).toISOString(),
        links: { ...r.links, review: `${r.prUrl}#pullrequestreview-1` },
        costUsd: 0.09,
      };
    }
    if (r.state === "queued" && now >= startAt) {
      changed = true;
      return { ...r, state: "running", startedAt: new Date(startAt).toISOString() };
    }
    return r;
  });
  if (changed) save(ctx, state);
}

function repoOf(state: GhStateRow, ctx: MockContext): GhRepoRow {
  const fullName = `${ctx.params.owner ?? ""}/${ctx.params.repo ?? ""}`;
  const r = state.repos.find((x) => x.fullName === fullName);
  if (!r) throw notFound("That repository");
  return r;
}

/** The space's enabled automations whose GitHub trigger watches the repo, as the real API. */
function watchersOf(ctx: MockContext, r: GhRepoRow): GithubRepoAutomation[] {
  return inSpace<AutomationRow>(ctx, T.automations)
    .filter(
      (a) =>
        a.enabled &&
        a.nodes.some((n) => n.type === GITHUB_NODE_TYPES.pullRequest && n.config.repo === r.fullName),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((a) => ({ automationId: a.id, name: a.name, href: `/automations/${a.id}` }));
}

function repoDto(ctx: MockContext, r: GhRepoRow): GithubRepoDto {
  return {
    fullName: r.fullName,
    private: r.private,
    defaultBranch: r.defaultBranch,
    canPush: r.canPush,
    archived: r.archived,
    paused: r.paused,
    automations: watchersOf(ctx, r),
    workspaceId: r.workspaceId,
    lastPoll: r.lastPoll,
    nextPollAt: r.nextPollAt,
  };
}

function limitsOf(ctx: MockContext, state: GhStateRow): GithubLimitsDto {
  const now = new Date(ctx.now());
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    day: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    resetsAt: midnight.toISOString(),
    // As the real API: the repos with counters today, under the default caps.
    repos: state.repos
      .filter((r) => state.usage[r.fullName])
      .map((r) => ({
        repo: r.fullName,
        reviews: state.usage[r.fullName]?.reviews ?? 0,
        reviewsPerDay: GITHUB_DEFAULT_CAPS.reviewsPerDay,
        fixes: state.usage[r.fullName]?.fixes ?? 0,
        fixesPerDay: GITHUB_DEFAULT_CAPS.fixesPerDay,
      })),
    running: state.runs.filter((r) => r.state === "running").length,
    queued: state.runs.filter((r) => r.state === "queued").length,
    rateLimit: state.rateLimit,
  };
}

const overviewOf = (ctx: MockContext, state: GhStateRow): GithubOverviewDto => ({
  connection: state.connection,
  limits: limitsOf(ctx, state),
  paused: state.paused,
});

/** The repo list needs a token GitHub accepts. */
function usable(c: GithubConnectionDto) {
  if (c.status === "missing" || c.status === "invalid" || c.status === "expired")
    throw conflict(
      c.status === "missing"
        ? "Connect a GitHub token first."
        : "The token doesn't work any more. Paste a new one first.",
    );
}

interface GhAnsweredRow {
  id: string;
  space: string;
  posted: boolean;
}

/** The queue's questions answered in this space: gone from the queue. */
export function answeredGithubQuestions(ctx: MockContext): Set<string> {
  const space = ctx.space();
  return new Set(
    ctx.db
      .table<GhAnsweredRow>(ANSWERED)
      .all()
      .filter((r) => r.space === space)
      .map((r) => r.id),
  );
}

/** The ids of `table`'s rows in this space. */
function idsInSpace(ctx: MockContext, table: string): Set<string> {
  const space = ctx.space();
  return new Set(
    ctx.db
      .table<{ id: string; space: string }>(table)
      .all()
      .filter((r) => r.space === space)
      .map((r) => r.id),
  );
}

/** The queue's entries run again in this space: under way. */
export const reviewingGithubPulls = (ctx: MockContext): Set<string> => idsInSpace(ctx, REVIEWING);

/** The queue's entries dismissed in this space: gone from the queue. */
export const dismissedGithubRuns = (ctx: MockContext): Set<string> => idsInSpace(ctx, DISMISSED);

/** The mock's stand-in for GitHub refusing the bot's reply: a note that says "offline". */
const OFFLINE = /offline/i;
const NOT_POSTED = "Saved in Polvo, but it could not be posted on GitHub. The fix still starts from it.";

export const routes = [
  // The review queue's question, answered here (github-loop design §5). Once: a second answer is a
  // 409. The id is the queue's (`fixtures/githubQueue.ts`), so it is not under `load`'s state.
  route("POST", `${BASE}/questions/:id/answer`, (ctx): GithubAnswerResult => {
    const v = parse(githubAnswerInput, ctx.body);
    const id = ctx.params.id!;
    const question = githubQueueEntries(new Date(ctx.now())).find((e) => e.sourceId === id && e.question);
    if (ctx.space() !== GITHUB_QUEUE_SPACE || !question) throw notFound("That question");
    if (answeredGithubQuestions(ctx).has(id)) throw conflict("This question was already answered.");
    if (v.choice && !question.question!.options.includes(v.choice)) throw invalid("Pick one of the question's options.");
    const posted = !OFFLINE.test(v.note ?? "");
    ctx.db.table<GhAnsweredRow>(ANSWERED).insert({ id, space: ctx.space(), posted });
    return { posted, message: posted ? null : NOT_POSTED };
  }),

  route("POST", `${BASE}/questions/:id/answer/post`, (ctx): GithubAnswerResult => {
    const table = ctx.db.table<GhAnsweredRow>(ANSWERED);
    const row = table.get(ctx.params.id!);
    if (!row || row.space !== ctx.space()) throw conflict("This question was not answered in Polvo.");
    table.update(row.id, { posted: true });
    return { posted: true, message: null };
  }),

  // A waiting entry of the review queue dismissed (#153). Idempotent, as the real route; the
  // question and any id not in the queue are a 404 (a question's id is not a run's).
  route("POST", `${BASE}/runs/:id/dismiss`, (ctx): GithubDismissResult => {
    const id = ctx.params.id!;
    if (ctx.space() !== GITHUB_QUEUE_SPACE || !isDismissableGithubEntry(id)) throw notFound("That run");
    const table = ctx.db.table<{ id: string; space: string }>(DISMISSED);
    if (!table.get(id)) table.insert({ id, space: ctx.space() });
    return { dismissed: true };
  }),

  // "Try again" on an entry of the review queue that can run again (`fixtures/githubQueue.ts`):
  // the run's ledger row, as the real route answers it. Any other pull request is not open here.
  route("POST", `${BASE}/repos/:owner/:repo/pulls/:number/run`, (ctx): GithubRunDto[] => {
    const pull = { repo: `${ctx.params.owner}/${ctx.params.repo}`, number: Number(ctx.params.number) };
    const out = ctx.space() === GITHUB_QUEUE_SPACE ? githubReviewAgain(new Date(ctx.now()), pull, () => ctx.uuid()) : null;
    if (!out) throw conflict("That pull request is not open.");
    const table = ctx.db.table<{ id: string; space: string }>(REVIEWING);
    if (out.starts && !table.get(out.starts)) table.insert({ id: out.starts, space: ctx.space() });
    return [out.run];
  }, 201),

  route("GET", `${BASE}/overview`, (ctx) => overviewOf(ctx, load(ctx))),

  route("GET", `${BASE}/connection`, (ctx) => load(ctx).connection),

  route("POST", `${BASE}/connection`, (ctx) => {
    const state = load(ctx);
    const raw = (ctx.body ?? {}) as { token?: unknown };
    // The same check and words as the real API (`githubTokenProblem`).
    const problem = githubTokenProblem(raw.token);
    if (problem) throw invalid("Check the token.", { issues: [{ key: "token", message: problem }] });
    const token = githubConnectInput.parse(raw).token;
    // The mock's stand-in for GitHub saying no.
    if (/bad|revoked/i.test(token))
      throw invalid("GitHub didn't accept the token.", {
        issues: [
          {
            key: "token",
            message: "GitHub didn't accept this token. Copy it again, or make a new one.",
          },
        ],
      });
    const connection = connectionFor("ok", Date.parse(ctx.now()));
    if (state.repos.length === 0) {
      // A first connection: the demo's three repos appear, with nothing installed on them (#622).
      setScenario(ctx, "ok", true);
      rebuild(ctx, "ok", state, true);
      return load(ctx).connection;
    }
    // A new token for a bot that was connected before: everything else stays as it was.
    setScenario(ctx, "ok", true);
    save(ctx, { ...state, scenario: "ok", connection });
    return connection;
  }),

  route("POST", `${BASE}/connection/check`, (ctx) => {
    const state = load(ctx);
    const connection = { ...state.connection, checkedAt: state.connection.status === "missing" ? null : ctx.now() };
    save(ctx, { ...state, connection });
    return connection;
  }),

  route("DELETE", `${BASE}/connection`, (ctx) => {
    const state = load(ctx);
    const connection = connectionFor("no_token", Date.parse(ctx.now()));
    // The automations stay as they are; with no token their triggers fire nothing.
    setScenario(ctx, "no_token", false);
    save(ctx, { ...state, scenario: "no_token", connection });
    return connection;
  }),

  route("GET", `${BASE}/repos`, (ctx) => {
    const state = load(ctx);
    usable(state.connection);
    const items = state.repos.map((r) => repoDto(ctx, r));
    const active = (x: GithubRepoDto) => (x.automations.length > 0 ? 0 : 1);
    items.sort((a, b) => active(a) - active(b) || a.fullName.localeCompare(b.fullName));
    return { items, truncated: false, fetchedAt: ctx.now() };
  }),

  route("POST", `${BASE}/repos/:owner/:repo/pause`, (ctx) => {
    const state = load(ctx);
    const r = repoOf(state, ctx);
    const { paused } = parse(githubPauseInput, ctx.body);
    r.paused = paused;
    save(ctx, state);
    return repoDto(ctx, r);
  }),

  route("POST", `${BASE}/pause`, (ctx) => {
    const state = load(ctx);
    const { paused } = parse(githubPauseInput, ctx.body);
    save(ctx, { ...state, paused });
    return overviewOf(ctx, { ...state, paused });
  }),

  route("GET", `${BASE}/runs`, (ctx) => {
    const state = load(ctx);
    const q = parse(githubRunListQuery, Object.fromEntries(ctx.query.entries()));
    const all = state.runs.filter(
      (r) => (q.repo === undefined || r.repo === q.repo) && (q.pr === undefined || r.prNumber === q.pr),
    );
    const from = q.cursor ? Number(q.cursor) || 0 : 0;
    const items: GithubRunDto[] = all.slice(from, from + q.limit);
    const next = from + q.limit;
    return { items, nextCursor: next < all.length ? String(next) : null };
  }),

  route("GET", `${BASE}/runs/:id`, (ctx) => {
    const run = load(ctx).runs.find((r) => r.id === ctx.params.id);
    if (!run) throw notFound("That run");
    return run;
  }),

  route("GET", `${BASE}/limits`, (ctx) => limitsOf(ctx, load(ctx))),

  /** Mock only, like the other plugins' demo states, but answering the GitHub overview. */
  route("POST", `${BASE}/demo`, (ctx) => {
    const v = (ctx.body ?? {}) as { scenario?: unknown };
    if (!isGithubScenario(v.scenario)) throw new HttpError("validation_error", "Unknown demo state");
    setScenario(ctx, v.scenario, v.scenario !== "no_token");
    return overviewOf(ctx, load(ctx));
  }),
];
