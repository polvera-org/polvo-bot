import {
  isTerminalGithubRunState,
  type GithubAnswerInput,
  type GithubAnswerResult,
  type GithubAutomationResetInput,
  type GithubCheckSuggestionsDto,
  type GithubConnectInput,
  type GithubConnectionDto,
  type GithubDismissResult,
  type GithubOverviewDto,
  type GithubPauseInput,
  type GithubRepoDto,
  type GithubRepoListDto,
  type GithubRepoPatch,
  type GithubRunDto,
  type Page,
} from "@polvo/shared";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { useInvalidateSpace } from "./hooks";
import { isMockTransport } from "./transport";
import { spaceKey } from "./queryClient";

/**
 * The GitHub plugin's own screen (contract §1, `docs/plans/health-github.contract.md`). Plain
 * functions over `request()`, same paths as the API without `/api`; the screen never knows
 * whether the mock or the real API answers. There is no live stream: the screen polls (§1.4).
 */

export type GithubOverview = GithubOverviewDto;
export type GithubConnection = GithubConnectionDto;
export type GithubRepo = GithubRepoDto;
export type GithubRun = GithubRunDto;

const BASE = "/plugins/github";
const repoPath = (fullName: string) => {
  const [owner = "", repo = ""] = fullName.split("/");
  return `${BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
};

/** How often the screen refreshes (contract §1.4), and how many runs a page holds. */
export const GITHUB_POLL_MS = { active: 2_000, idle: 30_000 } as const;
export const GITHUB_RUN_PAGE = 10;

export const getGithubOverview = () => request<GithubOverviewDto>(`${BASE}/overview`);
export const listGithubRepos = () => request<GithubRepoListDto>(`${BASE}/repos`);
export const listGithubRuns = (cursor?: string, limit = GITHUB_RUN_PAGE) =>
  request<Page<GithubRunDto>>(
    `${BASE}/runs?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
  );
export const connectGithub = (body: GithubConnectInput) =>
  request<GithubConnectionDto>(`${BASE}/connection`, { method: "POST", body });
export const checkGithubConnection = () =>
  request<GithubConnectionDto>(`${BASE}/connection/check`, { method: "POST" });
export const disconnectGithub = () =>
  request<GithubConnectionDto>(`${BASE}/connection`, { method: "DELETE" });
export const updateGithubRepo = (fullName: string, patch: GithubRepoPatch) =>
  request<GithubRepoDto>(repoPath(fullName), { method: "PATCH", body: patch });
export const pauseGithubRepo = (fullName: string, body: GithubPauseInput) =>
  request<GithubRepoDto>(`${repoPath(fullName)}/pause`, { method: "POST", body });
export const pauseGithub = (body: GithubPauseInput) =>
  request<GithubOverviewDto>(`${BASE}/pause`, { method: "POST", body });
export const resetGithubAutomation = (fullName: string) => {
  const body: GithubAutomationResetInput = { discardEdits: true };
  return request<GithubRepoDto>(`${repoPath(fullName)}/automation/reset`, {
    method: "POST",
    body,
  });
};

/**
 * Answers a bot's question from the Review page (github-loop design §5): recorded once (a second
 * answer is a 409), then posted in its thread on GitHub. `posted: false`: saved, not on GitHub yet;
 * `retryGithubAnswerPost` tries again.
 */
export const answerGithubQuestion = (id: string, body: GithubAnswerInput) =>
  request<GithubAnswerResult>(`${BASE}/questions/${encodeURIComponent(id)}/answer`, {
    method: "POST",
    body,
  });
export const retryGithubAnswerPost = (id: string) =>
  request<GithubAnswerResult>(`${BASE}/questions/${encodeURIComponent(id)}/answer/post`, {
    method: "POST",
  });

/**
 * The pull request a queue entry asks to run again (`QueueEntry.retry`), and the automation whose
 * run stopped when the queue knows it.
 */
export interface GithubPullRef {
  owner: string;
  repo: string;
  number: number;
  automationId?: string | undefined;
}

/**
 * Runs the automation again on a pull request's current commit ("Try again" on the Review page):
 * the one whose run stopped (`automationId`) when it still watches the repository, else the
 * repository's. The answer has the run's first ledger rows: one that is `skipped` or `failed`
 * says the review did not start, and why (`message`); none, that it had not reached its review yet.
 */
export const reviewGithubPullAgain = (pull: GithubPullRef) =>
  request<GithubRunDto[]>(`${repoPath(`${pull.owner}/${pull.repo}`)}/pulls/${pull.number}/run`, {
    method: "POST",
    body: pull.automationId ? { automationId: pull.automationId } : {},
  });

/**
 * Takes a waiting GitHub entry off the review queue (`POST .../runs/:id/dismiss`, `id` its
 * `sourceId`). It stays off until a new run on the pull request; the run's history is kept.
 */
export const dismissGithubRun = (id: string) =>
  request<GithubDismissResult>(`${BASE}/runs/${encodeURIComponent(id)}/dismiss`, { method: "POST" });

/** Check commands named after the repo's own scripts; the owner picks what to add. */
export const getGithubCheckSuggestions = (fullName: string) =>
  request<GithubCheckSuggestionsDto>(`${repoPath(fullName)}/check-suggestions`);

/** True while a run is queued or running: the activity list then refreshes every 2 s. */
export const hasActiveRun = (runs: readonly GithubRunDto[] | undefined): boolean =>
  (runs ?? []).some((r) => !isTerminalGithubRunState(r.state));

/**
 * Polling stops while the tab is hidden: TanStack Query pauses `refetchInterval` in a background
 * tab unless told otherwise. Said here so nobody turns it on by accident.
 */
const QUIET_IN_BACKGROUND = { refetchIntervalInBackground: false } as const;

/** Connection, limits and the global pause. Every 30 s while the screen is open. */
export function useGithubOverview(enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "github", "overview"),
    queryFn: getGithubOverview,
    enabled: spaceId !== null && enabled,
    refetchInterval: GITHUB_POLL_MS.idle,
    ...QUIET_IN_BACKGROUND,
  });
}

/** The repos the token can see. Only asked for while the token works (409 otherwise). */
export function useGithubRepos(enabled: boolean) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "github", "repos"),
    queryFn: listGithubRepos,
    enabled: spaceId !== null && enabled,
    refetchInterval: GITHUB_POLL_MS.idle,
    ...QUIET_IN_BACKGROUND,
  });
}

/** Recent runs, newest first, a page at a time. Every 2 s while one is going, else every 30 s. */
export function useGithubRuns(enabled = true) {
  const spaceId = useActiveSpaceId();
  return useInfiniteQuery({
    queryKey: spaceKey(spaceId, "github", "runs"),
    queryFn: ({ pageParam }) => listGithubRuns(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: spaceId !== null && enabled,
    refetchInterval: (q) =>
      hasActiveRun(q.state.data?.pages.flatMap((p) => p.items))
        ? GITHUB_POLL_MS.active
        : GITHUB_POLL_MS.idle,
    ...QUIET_IN_BACKGROUND,
  });
}

/** Suggested checks for a repo, asked for only while its Checks field is shown. */
export function useGithubCheckSuggestions(fullName: string, enabled: boolean) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "github", "check-suggestions", fullName),
    queryFn: () => getGithubCheckSuggestions(fullName),
    enabled: spaceId !== null && enabled,
    staleTime: 5 * 60_000,
  });
}

/** Everything on the screen hangs off one key, so a change refreshes all of it. */
function useGithubMutation<A, R>(fn: (a: A) => Promise<R>, alsoPlugins = false) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: fn,
    onSettled: async () => {
      await invalidate("github");
      if (alsoPlugins) await invalidate("plugins");
    },
  });
}

export const useConnectGithub = () => useGithubMutation(connectGithub, true);
export const useCheckGithubConnection = () =>
  useGithubMutation((_: void) => checkGithubConnection(), true);
export const useDisconnectGithub = () => useGithubMutation((_: void) => disconnectGithub(), true);
export const useUpdateGithubRepo = () =>
  useGithubMutation(({ fullName, patch }: { fullName: string; patch: GithubRepoPatch }) =>
    updateGithubRepo(fullName, patch),
  );
export const usePauseGithubRepo = () =>
  useGithubMutation(({ fullName, paused }: { fullName: string; paused: boolean }) =>
    pauseGithubRepo(fullName, { paused }),
  );
export const usePauseGithub = () => useGithubMutation((paused: boolean) => pauseGithub({ paused }));
export const useResetGithubAutomation = () =>
  useGithubMutation((fullName: string) => resetGithubAutomation(fullName));

/** Answering a question changes the review queue: it is read again whatever the outcome. */
export function useAnswerGithubQuestion() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: GithubAnswerInput }) =>
      answerGithubQuestion(id, body),
    onSettled: async () => {
      await invalidate("review");
      await invalidate("github");
    },
  });
}

/** A review asked for again changes the review queue: it is read again whatever the outcome. */
export function useReviewGithubPullAgain() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: reviewGithubPullAgain,
    onSettled: async () => {
      await invalidate("review");
      await invalidate("github");
    },
  });
}

/** A dismissal changes the review queue: it is read again whatever the outcome. */
export function useDismissGithubRun() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: dismissGithubRun,
    onSettled: async () => {
      await invalidate("review");
      await invalidate("github");
    },
  });
}

/** True while the demo data is on: the GitHub screen then offers its demo states. */
export const canPretendGithubStates = isMockTransport;

/** Mock only: put the GitHub screen in another state (contract §9). */
export const usePretendGithubState = () =>
  useGithubMutation(
    (scenario: string) =>
      request<GithubOverviewDto>(`${BASE}/demo`, { method: "POST", body: { scenario } }),
    true,
  );
