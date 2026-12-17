import type {
  HarnessDto,
  ModelCatalog,
  ModelCatalogProvider,
  HarnessInstallDto,
  HarnessSignInDto,
  PluginActionResult,
  PluginConfigIssues,
  PluginDto,
  PluginPatchInput,
} from "@polvo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError, request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";
import { useActiveSpaceId } from "../state/activeSpace";
import { isMockTransport } from "./transport";

export type Plugin = PluginDto;
export type HarnessInstall = HarnessInstallDto;
export type HarnessSignIn = HarnessSignInDto;
export type Harness = HarnessDto;
export type { PluginActionResult };

/** Manifests are host-level; enablement, settings and health are per space, so everything here is space-scoped. */
export const listPlugins = async () => (await request<{ items: Plugin[] }>("/plugins")).items;
const path = (id: string) => `/plugins/${encodeURIComponent(id)}`;
export const updatePlugin = (id: string, body: PluginPatchInput) =>
  request<Plugin>(path(id), { method: "PATCH", body });
/** Run the plugin's health check now and answer with the fresh plugin. */
export const checkPluginHealth = (id: string) =>
  request<Plugin>(`${path(id)}/health`, { method: "POST" });
/** Press one of the plugin's settings buttons ("Try it"). */
export const runPluginAction = (id: string, action: string) =>
  request<PluginActionResult>(`${path(id)}/actions/${encodeURIComponent(action)}`, {
    method: "POST",
  });
/** Harnesses contributed by the plugins enabled in this space, with their models. */
export const listHarnesses = async () => (await request<{ items: Harness[] }>("/harnesses")).items;

/**
 * How often an open plugin page reads the plugins again. The server can switch a setting off on
 * its own (a check that failed, another CLI version), and the app has no push channel for that, so
 * the page asks again rather than keep showing on what no longer works.
 */
export const PLUGINS_REFRESH_MS = 5000;

/**
 * The plugins of the active space. `live`: read again every `PLUGINS_REFRESH_MS` while the screen
 * is mounted and the tab is visible (the plugin page). Same key either way, so screens share it.
 */
export function usePlugins({ live = false }: { live?: boolean } = {}) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "plugins"),
    queryFn: listPlugins,
    enabled: spaceId !== null,
    refetchInterval: live ? PLUGINS_REFRESH_MS : false,
    refetchIntervalInBackground: false,
  });
}
export const useHarnesses = () => useSpaceQuery(["harnesses"], listHarnesses);

/** Settings problems the server found, by field key. Empty when the error is something else. */
export function pluginIssues(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError) || err.code !== "validation_error") return {};
  const issues = (err.details as Partial<PluginConfigIssues> | undefined)?.issues;
  if (!Array.isArray(issues)) return {};
  const out: Record<string, string> = {};
  for (const i of issues) if (i && typeof i.key === "string") out[i.key] = String(i.message);
  return out;
}

/**
 * Switch on or off, or save settings. Switching shows at once (the list updates before the server
 * answers) and goes back if the server refuses.
 */
export function useUpdatePlugin() {
  const invalidate = useInvalidateSpace();
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  const key = spaceKey(spaceId, "plugins");
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: PluginPatchInput }) => updatePlugin(id, patch),
    onMutate: async ({ id, patch }) => {
      if (patch.enabled === undefined) return { before: undefined };
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<Plugin[]>(key);
      qc.setQueryData<Plugin[]>(key, (list) =>
        list?.map((p) =>
          p.id === id
            ? {
                ...p,
                state: { ...p.state, enabled: patch.enabled ?? p.state.enabled },
                status: { ...p.status, enabled: patch.enabled ?? p.status.enabled },
              }
            : p,
        ),
      );
      return { before };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before);
    },
    // Switching changes harnesses, node types and bundled content: refresh the whole space.
    // A settings save touches only this plugin and what depends on it.
    onSettled: (_data, _err, { patch }) =>
      patch.enabled !== undefined
        ? invalidate()
        : Promise.all([invalidate("plugins"), invalidate("harnesses")]).then(() => undefined),
  });
}

export function useCheckPluginHealth() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: checkPluginHealth,
    onSuccess: () => invalidate("plugins"),
  });
}

export function useRunPluginAction() {
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: string }) => runPluginAction(id, action),
  });
}

/** True while the mock transport is on: the plugin page then offers "Demo states". */
export const canPretendPluginStates = isMockTransport;

/** Mock only. Pretend the machine is in another state, or forget the saved keys. */
export function usePretendPluginState() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; scenario?: string; forgetSecrets?: boolean }) =>
      request<Plugin>(`${path(id)}/demo`, { method: "POST", body }),
    onSuccess: () => invalidate("plugins"),
  });
}

/** The harness CLI this server installs for a harness plugin (workspace container only). */
export const getHarnessInstall = (id: string) => request<HarnessInstall>(`${path(id)}/install`);
/** Start installing the pinned CLI (the space's owner only); answers the status at once. */
export const installHarness = (id: string) =>
  request<HarnessInstall>(`${path(id)}/install`, { method: "POST" });

/** A provider's model list, for a plugin's model field (#766). */
export const getModelCatalog = (pluginId: string, provider: ModelCatalogProvider) =>
  request<ModelCatalog>(`${path(pluginId)}/model-catalog/${provider}`);

/**
 * `provider` null: no list. `keySaved` is in the key, so a list that needs the key (OpenAI) is
 * asked again once the key is saved.
 */
export function useModelCatalog(pluginId: string, provider: ModelCatalogProvider | null, keySaved: boolean) {
  return useQuery({
    queryKey: ["model-catalog", pluginId, provider, keySaved],
    queryFn: () => getModelCatalog(pluginId, provider!),
    enabled: provider !== null,
    staleTime: (query) => (query.state.data?.available ? 15 * 60_000 : 30_000),
    retry: false,
  });
}

/** How often the page asks again while an install runs. */
export const HARNESS_INSTALL_POLL_MS = 1000;

/**
 * The install status of a harness plugin's CLI. Null when the plugin has none to install (404).
 * Read again every second while an install runs.
 */
export function useHarnessInstall(id: string, enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "harness-install", id),
    queryFn: async () => {
      try {
        return await getHarnessInstall(id);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    },
    enabled: spaceId !== null && enabled,
    refetchInterval: (q) =>
      q.state.data?.state === "installing" ? HARNESS_INSTALL_POLL_MS : false,
  });
}

export function useInstallHarness() {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useMutation({
    mutationFn: installHarness,
    onSuccess: (dto, id) => qc.setQueryData(spaceKey(spaceId, "harness-install", id), dto),
  });
}

/**
 * Signing a harness CLI in from the page ("Log in with your Claude account", workspace container
 * only): the server runs the CLI's own sign-in, shows its link, and takes the code.
 */
export const getHarnessSignIn = (id: string) => request<HarnessSignIn>(`${path(id)}/sign-in`);
export const startHarnessSignIn = (id: string) =>
  request<HarnessSignIn>(`${path(id)}/sign-in`, { method: "POST" });
export const sendHarnessSignInCode = (id: string, sessionId: string, code: string) =>
  request<HarnessSignIn>(`${path(id)}/sign-in/code`, { method: "POST", body: { sessionId, code } });
export const cancelHarnessSignIn = (id: string, sessionId: string) =>
  request<HarnessSignIn>(`${path(id)}/sign-in/cancel`, { method: "POST", body: { sessionId } });
/** Removes a sign-in the server keeps as a login file (Codex, Antigravity). */
export const signOutHarness = (id: string) =>
  request<HarnessSignIn>(`${path(id)}/sign-out`, { method: "POST" });

/** How often the page asks again while a sign-in runs. */
export const HARNESS_SIGN_IN_POLL_MS = 1000;
const SIGN_IN_RUNNING = new Set(["starting", "waiting", "checking"]);

/**
 * A harness plugin's sign-in from the page. Null when the plugin has none (404). Read again every
 * second while one runs, so the link, the check and the end show without a reload.
 */
export function useHarnessSignIn(id: string, enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "harness-sign-in", id),
    queryFn: async () => {
      try {
        return await getHarnessSignIn(id);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    },
    enabled: spaceId !== null && enabled,
    refetchInterval: (q) =>
      SIGN_IN_RUNNING.has(q.state.data?.session?.state ?? "") ? HARNESS_SIGN_IN_POLL_MS : false,
  });
}

/** Start, send the code, cancel, sign out: each answers the fresh status, which replaces the cached one. */
export function useHarnessSignInActions(id: string) {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  const put = (dto: HarnessSignIn) =>
    qc.setQueryData(spaceKey(spaceId, "harness-sign-in", id), dto);
  return {
    start: useMutation({ mutationFn: () => startHarnessSignIn(id), onSuccess: put }),
    send: useMutation({
      mutationFn: ({ sessionId, code }: { sessionId: string; code: string }) =>
        sendHarnessSignInCode(id, sessionId, code),
      onSuccess: put,
    }),
    cancel: useMutation({
      mutationFn: (sessionId: string) => cancelHarnessSignIn(id, sessionId),
      onSuccess: put,
    }),
    signOut: useMutation({ mutationFn: () => signOutHarness(id), onSuccess: put }),
  };
}
