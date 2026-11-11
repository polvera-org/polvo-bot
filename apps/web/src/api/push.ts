import {
  PUSH_PRESENCE_BEAT_MS,
  type PushDeviceDto,
  type PushPrefsDto,
  type PushPrefsPatch,
  type PushStateDto,
  type PushSubscribeInput,
  type PushTestResultDto,
} from "@polvo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { usePageVisible } from "../lib/visible";
import { request } from "./client";

/**
 * Web Push, the server side (`/api/push`, per owner, no space). Plain functions over `request()`,
 * same paths as the API without `/api`; the mock answers the same. What the browser itself does
 * (permission, the service worker's subscription) is in `lib/push.ts`.
 */

export type PushState = PushStateDto;
export type PushDevice = PushDeviceDto;
export type PushPrefs = PushPrefsDto;

const none = { space: false } as const;

export const getPushState = () => request<PushStateDto>("/push", none);
export const subscribePush = (body: PushSubscribeInput) =>
  request<PushDeviceDto>("/push/subscriptions", { ...none, method: "POST", body });
export const removePushDevice = (id: string) =>
  request<void>(`/push/subscriptions/${encodeURIComponent(id)}`, { ...none, method: "DELETE" });
export const unsubscribePush = (endpoint: string) =>
  request<void>("/push/unsubscribe", { ...none, method: "POST", body: { endpoint } });
export const updatePushPrefs = (patch: PushPrefsPatch) =>
  request<PushPrefsDto>("/push/prefs", { ...none, method: "PATCH", body: patch });
export const sendPushTest = (deviceId?: string) =>
  request<PushTestResultDto>("/push/test", {
    ...none,
    method: "POST",
    body: deviceId ? { deviceId } : {},
  });
export const sendPushPresence = (visible: boolean) =>
  request<void>("/push/presence", { ...none, method: "POST", body: { visible } });

/** Owner-level, so not under the space root: switching spaces does not refetch it. */
export const PUSH_KEY = ["push"] as const;

export function usePushState(enabled = true) {
  return useQuery({ queryKey: PUSH_KEY, queryFn: getPushState, enabled });
}

function usePushMutation<A, R>(fn: (a: A) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => qc.invalidateQueries({ queryKey: PUSH_KEY }),
  });
}

export const useSubscribePush = () => usePushMutation(subscribePush);
export const useRemovePushDevice = () => usePushMutation(removePushDevice);
export const useUnsubscribePush = () => usePushMutation(unsubscribePush);
export const useSendPushTest = () => usePushMutation((deviceId?: string) => sendPushTest(deviceId));

/** The switches apply at once: the cache moves first and goes back if the server says no. */
export function useUpdatePushPrefs() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: updatePushPrefs,
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: PUSH_KEY });
      const before = qc.getQueryData<PushStateDto>(PUSH_KEY);
      if (before) qc.setQueryData<PushStateDto>(PUSH_KEY, { ...before, prefs: { ...before.prefs, ...patch } });
      return { before };
    },
    onError: (_err, _patch, ctx) => {
      if (ctx?.before) qc.setQueryData(PUSH_KEY, ctx.before);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: PUSH_KEY }),
  });
}

/**
 * Tells the server while this window is in view, so a run that ends while you watch it does not
 * also buzz your phone. Only when there is a device to spare: no devices, no requests.
 */
export function usePushPresence(): void {
  const state = usePushState();
  const active = Boolean(state.data?.available && state.data.devices.length > 0);
  const visible = usePageVisible();
  useEffect(() => {
    if (!active) return;
    const say = (v: boolean) => void sendPushPresence(v).catch(() => undefined);
    if (!visible) {
      say(false);
      return;
    }
    say(true);
    const beat = setInterval(() => say(true), PUSH_PRESENCE_BEAT_MS);
    return () => clearInterval(beat);
  }, [active, visible]);
}
