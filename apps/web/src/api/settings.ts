import type {
  AboutDto,
  AccountDeleteInput,
  DeleteResult,
  FolderBrowseDto,
  SpaceDeleteInput,
  BudgetDto,
  BudgetPatch,
  CredentialCreateInput,
  CredentialDto,
  CredentialUpdateInput,
  HarnessCheck,
  IsolationReportDto,
  SpaceSettingsDto,
  TrustedHostsDto,
  SpaceSettingsPatch,
  WorkspaceBranchesDto,
  WorkspaceCheckDto,
  WorkspaceCreateInput,
  WorkspaceDto,
  WorkspaceSavedDto,
  WorkspacePatchInput,
} from "@polvo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getActiveSpaceId, setActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { ApiError, request } from "./client";
import { spaceKey } from "./queryClient";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { isMockTransport } from "./transport";

export type Workspace = WorkspaceDto;
/** A folder as saved, with what the screen should warn about (#227). */
export type WorkspaceSaved = WorkspaceSavedDto;
export type Credential = CredentialDto;
export type Budget = BudgetDto;
export type About = AboutDto;

/* ---- budget: how much this space may spend on agent runs ---- */

export const getBudget = () => request<Budget>("/budget");
export const updateBudget = (body: BudgetPatch) =>
  request<Budget>("/budget", { method: "PATCH", body });
export const useBudget = () => useSpaceQuery(["budget"], getBudget);
export function useUpdateBudget() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: updateBudget, onSuccess: () => invalidate("budget") });
}

/* ---- space settings: the time zone schedules use (space-scoped) ---- */

export type SpaceSettings = SpaceSettingsDto;
export const getSpaceSettings = () => request<SpaceSettings>("/space/settings");
export const updateSpaceSettings = (body: SpaceSettingsPatch) =>
  request<SpaceSettings>("/space/settings", { method: "PATCH", body });
export const useSpaceSettings = () => useSpaceQuery(["space-settings"], getSpaceSettings);
export function useUpdateSpaceSettings() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: updateSpaceSettings,
    onSuccess: () => invalidate("space-settings"),
  });
}

/**
 * Archive a space: host-level, answers 204. Added by `ui-settings` next to the spaces hooks it
 * does not own (rename and add live in `spaces.ts`).
 */
export const archiveSpace = (id: string) =>
  request<void>(`/spaces/${encodeURIComponent(id)}/archive`, { method: "POST", space: false });
export function useArchiveSpace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: archiveSpace,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["spaces"] }),
  });
}

/* ---- hard delete: a space, or the whole account (Settings › About, "Danger zone") ---- */

/**
 * Deletes a space for good: its chats, agents, automations, files and keys. `confirm` is
 * the phrase `sudo delete <space name>`; the server checks it and the password again.
 */
export const deleteSpace = (id: string, body: SpaceDeleteInput) =>
  request<DeleteResult>(`/spaces/${encodeURIComponent(id)}`, { method: "DELETE", body, space: false });

/** Deletes the account and every space. The server signs the browser out. */
export const deleteAccount = (body: AccountDeleteInput) =>
  request<DeleteResult>("/account", { method: "DELETE", body, space: false });

/**
 * After a space is gone: forget it as the active one and reset every cached answer, so the app
 * picks another space (or, with none left, asks for a new one).
 */
export function useDeleteSpace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: SpaceDeleteInput & { id: string }) => deleteSpace(id, body),
    onSuccess: (_res, { id }) => {
      if (getActiveSpaceId() === id) setActiveSpaceId(null);
      void qc.resetQueries();
    },
  });
}

/** After the account is gone nothing cached is true: the guard then opens first-run setup. */
export function useDeleteAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deleteAccount,
    onSuccess: () => {
      setActiveSpaceId(null);
      void qc.resetQueries();
    },
  });
}

/* ---- about: facts about this install (host-level, the same in every space) ---- */

export const getAbout = () => request<About>("/about", { space: false });
export const useAbout = () =>
  useQuery({ queryKey: ["about"], queryFn: getAbout, staleTime: 5 * 60_000 });

/* ---- the walls' self-test as the running server holds it (owner only, host-level) ---- */
export type IsolationReport = IsolationReportDto;
export const getIsolation = () =>
  request<IsolationReport>("/instance/isolation", { space: false });
/** Fails (403) for anyone but the owner; the caller shows nothing then, so no retry. */
export const useIsolation = () =>
  useQuery({ queryKey: ["isolation"], queryFn: getIsolation, staleTime: 60_000, retry: false });

/* ---- POLVO_EGRESS_TRUSTED_HOSTS as the running server holds it (owner only, read-only) ---- */
export type TrustedHost = TrustedHostsDto["items"][number];
export const getTrustedHosts = async () =>
  (await request<TrustedHostsDto>("/instance/trusted-hosts", { space: false })).items;
/** Fails (403) for anyone but the owner; the caller shows nothing then, so no retry. */
export const useTrustedHosts = () =>
  useQuery({ queryKey: ["trusted-hosts"], queryFn: getTrustedHosts, staleTime: 60_000, retry: false });

/**
 * The programs agents think with, as this machine has them (host-level, signed in). `recheck`
 * looks again instead of answering from the last look.
 */
export const getPrograms = async (opts: { recheck?: boolean } = {}) =>
  (
    await request<{ items: HarnessCheck[] }>("/programs", {
      space: false,
      query: { recheck: opts.recheck ? "1" : undefined },
    })
  ).items;
export const usePrograms = () => useQuery({ queryKey: ["programs"], queryFn: () => getPrograms() });
/** "Check again": look for the programs afresh, and keep what was found. */
export function useRecheckPrograms() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => getPrograms({ recheck: true }),
    onSuccess: (items) => qc.setQueryData(["programs"], items),
  });
}

/* ---- workspaces: the repos (or folders) agents work in ---- */

const ws = (id: string) => `/workspaces/${encodeURIComponent(id)}`;
export const listWorkspaces = async () =>
  (await request<{ items: Workspace[] }>("/workspaces")).items;
export const createWorkspace = (body: WorkspaceCreateInput) =>
  request<Workspace>("/workspaces", { method: "POST", body });
export const updateWorkspace = (id: string, body: WorkspacePatchInput) =>
  request<WorkspaceSaved>(ws(id), { method: "PATCH", body });
/** The server's sentence when it refused a target branch the folder's remote does not have. */
export function branchRefusalOf(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const d = err.details;
  return typeof d === "object" && d !== null && (d as { reason?: unknown }).reason === "branch_not_found"
    ? err.message
    : null;
}
export const deleteWorkspace = (id: string) => request<void>(ws(id), { method: "DELETE" });
/** "Can polvo reach it?" Never throws for an unreachable folder: that is `ok: false`. */
export const checkWorkspace = (id: string) =>
  request<WorkspaceCheckDto>(`${ws(id)}/check`, { method: "POST" });
export const useCheckWorkspace = () => useMutation({ mutationFn: checkWorkspace });
/** A folder's branches, newest commit first; never an agent's own. 409 `not_git` for a plain folder. */
export const listWorkspaceBranches = (
  id: string,
  opts: { q?: string; limit?: number; refresh?: boolean } = {},
) =>
  request<WorkspaceBranchesDto>(`${ws(id)}/branches`, {
    query: {
      q: opts.q || undefined,
      limit: opts.limit,
      refresh: opts.refresh ? "true" : undefined,
    },
  });
/** How many branches a folder's list shows at once (the server's default); `q` finds the others. */
export const BRANCH_LIST_LIMIT = 50;
/**
 * The branches a folder can go to, read when its menu opens: the newest `BRANCH_LIST_LIMIT`, or
 * those whose names start with `q`.
 */
export const useWorkspaceBranches = (id: string, enabled = true, q = "") =>
  useSpaceQuery(
    ["workspaces", id, "branches", ...(q ? [{ q }] : [])],
    () => listWorkspaceBranches(id, { ...(q ? { q } : {}), limit: BRANCH_LIST_LIMIT }),
    enabled && id !== "",
  );
/**
 * Fetches the folder from its remote, then lists its branches again: a branch pushed since the
 * last fetch shows. The unfiltered list takes the answer; the filtered ones are read again.
 */
export function useRefreshWorkspaceBranches(id: string) {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useMutation({
    mutationFn: () => listWorkspaceBranches(id, { refresh: true, limit: BRANCH_LIST_LIMIT }),
    onSuccess: (data) => {
      const key = spaceKey(spaceId, "workspaces", id, "branches");
      qc.setQueryData(key, data);
      void qc.invalidateQueries({ queryKey: key, predicate: (q) => q.queryKey.length > key.length });
    },
  });
}

/** The folders of one folder on the computer running polvo (`GET /workspaces/browse`, #626). */
export const browseFolders = (path: string | null, showHidden: boolean) =>
  request<FolderBrowseDto>("/workspaces/browse", {
    query: { ...(path ? { path } : {}), ...(showHidden ? { showHidden: "1" } : {}) },
  });

/** The folder picker's listing: `path` null is the home folder. Kept while the next one loads. */
export function useFolderBrowse(path: string | null, showHidden: boolean, enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "folder-browse", path, showHidden),
    queryFn: () => browseFolders(path, showHidden),
    enabled: spaceId !== null && enabled,
    placeholderData: (previous) => previous,
    retry: false,
  });
}

/** How often the folder list asks again while a folder is still being copied. */
export const COPYING_POLL_MS = 3_000;

/** The space's folders. While one is still copying, the list asks again until it is done. */
export function useWorkspaces() {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "workspaces"),
    queryFn: listWorkspaces,
    enabled: spaceId !== null,
    refetchInterval: (q) =>
      (q.state.data ?? []).some((w) => w.status === "cloning") ? COPYING_POLL_MS : false,
  });
}

export function useCreateWorkspace() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: createWorkspace, onSuccess: () => invalidate("workspaces") });
}
export function useUpdateWorkspace() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: WorkspacePatchInput }) =>
      updateWorkspace(id, patch),
    onSuccess: () => invalidate("workspaces"),
  });
}
export function useDeleteWorkspace() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deleteWorkspace, onSuccess: () => invalidate("workspaces") });
}

/* ---- credentials: write-only secrets the host injects for plugins/tools ---- */

const cred = (id: string) => `/credentials/${encodeURIComponent(id)}`;
export const listCredentials = async () =>
  (await request<{ items: Credential[] }>("/credentials")).items;
export const createCredential = (body: CredentialCreateInput) =>
  request<Credential>("/credentials", { method: "POST", body });
export const updateCredential = (id: string, body: CredentialUpdateInput) =>
  request<Credential>(cred(id), { method: "PATCH", body });
export const deleteCredential = (id: string) => request<void>(cred(id), { method: "DELETE" });

export const useCredentials = () => useSpaceQuery(["credentials"], listCredentials);

export function useCreateCredential() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: createCredential, onSuccess: () => invalidate("credentials") });
}
export function useUpdateCredential() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: CredentialUpdateInput }) =>
      updateCredential(id, patch),
    onSuccess: () => invalidate("credentials"),
  });
}
export function useDeleteCredential() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deleteCredential, onSuccess: () => invalidate("credentials") });
}

/* ---- demo data (mock transport only) ---- */

/** Whether the "reset demo data" action applies: only while the mock server is the backend. */
export const canResetDemoData = isMockTransport;

/** Mock-only route: reseeds every fixture and forgets session mutations. */
export const resetDemoData = () => request<void>("/__mock/reset", { method: "POST", space: false });

export function useResetDemoData() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: resetDemoData, onSuccess: () => qc.invalidateQueries() });
}
