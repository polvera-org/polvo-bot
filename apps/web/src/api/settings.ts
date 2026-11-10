import type {
  CredentialCreateInput,
  CredentialDto,
  CredentialUpdateInput,
  WorkspaceCreateInput,
  WorkspaceDto,
  WorkspacePatchInput,
} from "@polvo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { isMockTransport } from "./transport";

export type Workspace = WorkspaceDto;
export type Credential = CredentialDto;

/* ---- workspaces: the repos (or folders) agents work in ---- */

const ws = (id: string) => `/workspaces/${encodeURIComponent(id)}`;
export const listWorkspaces = async () =>
  (await request<{ items: Workspace[] }>("/workspaces")).items;
export const createWorkspace = (body: WorkspaceCreateInput) =>
  request<Workspace>("/workspaces", { method: "POST", body });
export const updateWorkspace = (id: string, body: WorkspacePatchInput) =>
  request<Workspace>(ws(id), { method: "PATCH", body });
export const deleteWorkspace = (id: string) => request<void>(ws(id), { method: "DELETE" });

export const useWorkspaces = () => useSpaceQuery(["workspaces"], listWorkspaces);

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
