import type {
  AutomationDto,
  AutomationGraph,
  AutomationInput,
  AutomationNodeType,
  AutomationPatch,
  AutomationRunDto,
  AutomationUpdatePreview,
  BundledAutomationDto,
  EditorCatalog,
  GraphIssue,
  InvalidGraphDetails,
} from "@polvo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { ApiError, request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";

export type Automation = AutomationDto;
export type AutomationRun = AutomationRunDto;
export type BundledAutomation = BundledAutomationDto;
export type { AutomationNodeType, EditorCatalog, GraphIssue };

const path = (id: string) => `/automations/${encodeURIComponent(id)}`;
const runPath = (runId: string) => `/automation-runs/${encodeURIComponent(runId)}`;

export const listAutomations = async () =>
  (await request<{ items: Automation[] }>("/automations")).items;
export const listNodeTypes = async () =>
  (await request<{ items: AutomationNodeType[] }>("/automations/node-types")).items;
export const getAutomation = (id: string) => request<Automation>(path(id));
export const createAutomation = (body: AutomationInput) =>
  request<Automation>("/automations", { method: "POST", body });
export const updateAutomation = (id: string, body: AutomationPatch) =>
  request<Automation>(path(id), { method: "PATCH", body });
export const deleteAutomation = (id: string) => request<void>(path(id), { method: "DELETE" });
/** Run now ("Run it now"), whatever the trigger, on or off. Refused while it has errors. */
export const runAutomation = (id: string, note?: string) =>
  request<AutomationRun>(`${path(id)}/run`, {
    method: "POST",
    body: note ? { note } : {},
  });
export const listAutomationRuns = async (id: string) =>
  (await request<{ items: AutomationRun[] }>(`${path(id)}/runs`)).items;
export const getAutomationRun = (runId: string) => request<AutomationRun>(runPath(runId));

/** What the editor draws steps, forms and the "insert" list from (`EditorCatalog`). */
export const getEditorCatalog = () => request<EditorCatalog>("/automations/catalog");
/** Checks a graph without saving it. */
export const validateAutomationGraph = async (graph: AutomationGraph, signal?: AbortSignal) =>
  (
    await request<{ issues: GraphIssue[] }>("/automations/validate", {
      method: "POST",
      body: graph,
      ...(signal ? { signal } : {}),
    })
  ).issues;
/** Ready-made automations the plugins in this space offer. */
export const listBundledAutomations = async () =>
  (await request<{ items: BundledAutomation[] }>("/automations/bundled")).items;
/** Adds a copy of a ready-made automation, switched off (and the agents it needs). */
export const installBundledAutomation = (key: string, pluginId?: string) =>
  request<Automation>("/automations/bundled/install", {
    method: "POST",
    body: pluginId ? { key, pluginId } : { key },
  });
/** What taking the plugin's version would change (the copy as it is, and the plugin's version). */
export const getAutomationUpdatePreview = (id: string) =>
  request<AutomationUpdatePreview>(`${path(id)}/update-preview`);
/** Takes the plugin's version. A copy the owner changed needs `force` (409 `edited` otherwise). */
export const applyAutomationUpdate = (id: string, force = false) =>
  request<Automation>(`${path(id)}/update`, { method: "POST", body: force ? { force } : {} });
/** A copy, switched off, named "<name> (copy)": same steps, same connections. */
export const duplicateAutomation = (id: string) =>
  request<Automation>(`${path(id)}/duplicate`, { method: "POST" });
/** Yes or no to a step of a run that waits for the owner. */
export const decideAutomationStep = (runId: string, nodeId: string, decision: "approve" | "deny") =>
  request<AutomationRun>(`${runPath(runId)}/steps/${encodeURIComponent(nodeId)}/decision`, {
    method: "POST",
    body: { decision },
  });
export const cancelAutomationRun = (runId: string) =>
  request<AutomationRun>(`${runPath(runId)}/cancel`, { method: "POST" });
/** A new run that keeps what succeeded and does the rest again (a failed or stopped run). */
export const retryAutomationRun = (runId: string) =>
  request<AutomationRun>(`${runPath(runId)}/retry`, { method: "POST" });

/** The issues a save or run was refused for, when that is why it was refused. */
export function refusedIssues(err: unknown): GraphIssue[] | null {
  if (!(err instanceof ApiError)) return null;
  const d = err.details as Partial<InvalidGraphDetails> | undefined;
  return d && d.reason === "invalid_graph" && Array.isArray(d.issues) ? d.issues : null;
}

export const useAutomations = () => useSpaceQuery(["automations"], listAutomations);
export const useNodeTypes = () => useSpaceQuery(["automations", "node-types"], listNodeTypes);
export const useAutomation = (id: string) =>
  useSpaceQuery(["automations", id], () => getAutomation(id), id !== "");
export const useAutomationRuns = (id: string) =>
  useSpaceQuery(["automations", id, "runs"], () => listAutomationRuns(id), id !== "");
export const useEditorCatalog = () => useSpaceQuery(["automations", "catalog"], getEditorCatalog);
export const useBundledAutomations = () =>
  useSpaceQuery(["automations", "bundled"], listBundledAutomations);
export const useAutomationUpdatePreview = (id: string, enabled = true) =>
  useSpaceQuery(
    ["automations", id, "update-preview"],
    () => getAutomationUpdatePreview(id),
    id !== "" && enabled,
  );
/** One run (null: none yet). The editor refreshes it while it is going. */
export function useAutomationRun(runId: string | null) {
  return useSpaceQuery(
    ["automation-runs", runId ?? ""],
    () => getAutomationRun(runId ?? ""),
    runId !== null,
  );
}

export function useCreateAutomation() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: createAutomation, onSuccess: () => invalidate("automations") });
}

export function useUpdateAutomation() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: AutomationPatch }) =>
      updateAutomation(id, patch),
    onSuccess: () => invalidate("automations"),
  });
}

export function useDeleteAutomation() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: deleteAutomation, onSuccess: () => invalidate("automations") });
}

export function useRunAutomation() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (id: string) => runAutomation(id),
    onSuccess: () => invalidate("automations"),
  });
}

/** "Run it now", with an optional note the first step can read as `{{trigger.text}}`. */
export function useRunAutomationNow() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) => runAutomation(id, note),
    onSuccess: async () => {
      await invalidate("automations");
      await invalidate("threads");
    },
  });
}

const RUN_POLL_MS = 1000;
const going = (r: AutomationRun | undefined) =>
  r !== undefined && (r.status === "running" || r.status === "queued");

/** One run that refreshes itself while it is going (a step finishing, a question waiting). */
export function useLiveAutomationRun(runId: string) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "automation-runs", runId),
    queryFn: () => getAutomationRun(runId),
    enabled: spaceId !== null && runId !== "",
    refetchInterval: (q) => (going(q.state.data) ? RUN_POLL_MS : false),
  });
}

/** The owner's yes or no to a waiting step of a run. */
export function useDecideAutomationStep(runId: string) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ nodeId, decision }: { nodeId: string; decision: "approve" | "deny" }) =>
      decideAutomationStep(runId, nodeId, decision),
    onSuccess: async () => {
      await invalidate("automation-runs");
      await invalidate("automations");
      await invalidate("threads");
    },
  });
}

export function useCancelAutomationRun(runId: string) {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: () => cancelAutomationRun(runId),
    onSuccess: async () => {
      await invalidate("automation-runs");
      await invalidate("automations");
      await invalidate("threads");
    },
  });
}

/** A copy, switched off, named "<name> (copy)": same steps, same connections. */
export function useDuplicateAutomation() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (a: Pick<Automation, "id">) => duplicateAutomation(a.id),
    onSuccess: () => invalidate("automations"),
  });
}

/** Takes the plugin's newer version of a ready-made automation. */
export function useApplyAutomationUpdate() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, force }: { id: string; force?: boolean }) =>
      applyAutomationUpdate(id, force),
    onSuccess: () => invalidate("automations"),
  });
}

export function useRetryAutomationRun() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: retryAutomationRun,
    onSuccess: async () => {
      await invalidate("automation-runs");
      await invalidate("automations");
      await invalidate("threads");
    },
  });
}

export function useInstallBundledAutomation() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ key, pluginId }: { key: string; pluginId?: string }) =>
      installBundledAutomation(key, pluginId),
    onSuccess: async () => {
      await invalidate("automations");
      await invalidate("agents");
    },
  });
}
