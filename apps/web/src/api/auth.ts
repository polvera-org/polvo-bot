import type {
  MeResult,
  SetupInput,
  SetupResult,
  SetupStatus,
  SignInInput,
  StarterAgent,
  User,
} from "@polvo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { setActiveSpaceId } from "../state/activeSpace";
import { endLiveCall } from "../state/liveCall";
import { ApiError, browserTimeZone, request } from "./client";
import { openAgentChat, sendThreadMessage } from "./threads";
import { isMockTransport } from "./transport";

export type { SetupStatus, StarterAgent, User };
export type HarnessCheck = SetupStatus["harnesses"][number];

/* ---- review switches (mock transport only) ---- */

/**
 * `?fresh=1` on any app address puts the in-browser mock back to a fresh install, so the first
 * run can be walked through by hand; `&machine=login|none|manual` picks what the harness check finds and
 * `&code=1` makes setup ask for a setup code. `?demo=1` brings the sample data back, signed in.
 * Read once per page load, before the first `GET /me`, then taken out of the address bar. A real
 * API build ignores all of it (`isMockTransport()` is a constant there).
 */
let reviewSwitchesRead = false;
async function applyReviewSwitches(): Promise<void> {
  if (reviewSwitchesRead || !isMockTransport() || typeof window === "undefined") return;
  reviewSwitchesRead = true;
  const url = new URL(window.location.href);
  const q = url.searchParams;
  if (!q.has("fresh") && !q.has("demo")) return;
  if (q.has("fresh")) {
    const machine = q.get("machine");
    await request<void>("/__mock/fresh-install", {
      method: "POST",
      space: false,
      body: {
        machine: machine === "login" || machine === "none" || machine === "manual" ? machine : "ready",
        code: q.get("code") === "1",
      },
    });
  } else {
    await request<void>("/__mock/sample-data", { method: "POST", space: false });
  }
  for (const k of ["fresh", "demo", "machine", "code"]) q.delete(k);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

/**
 * The single owner. `GET /me` answers the owner, or 401 when nobody is signed in; the guard then
 * sends a fresh install to `/welcome` and everyone else to `/sign-in`.
 */
export const getMe = async (): Promise<User | null> => {
  await applyReviewSwitches();
  try {
    return (await request<MeResult>("/me", { space: false })).user;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
};

export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: getMe, staleTime: 5 * 60_000 });
}

/** Does this install still need its first-run setup, and which harness CLIs did the host find? */
export const getSetupStatus = (opts: { recheck?: boolean } = {}) =>
  request<SetupStatus>("/setup", {
    space: false,
    query: { recheck: opts.recheck ? "1" : undefined },
  });
/** The browser's time zone goes along, so the first space's schedules and budgets run in it. */
export const runSetup = (body: SetupInput) =>
  request<SetupResult>("/setup", {
    method: "POST",
    body: { ...browserTimeZone(), ...body },
    space: false,
  });
export const signIn = (body: SignInInput) =>
  request<MeResult>("/auth/sign-in", { method: "POST", body, space: false });
/**
 * Set by a deliberate sign-out, so the guard does not offer to bring the owner back to the screen
 * they signed out from (a sign-in that ran out does). Read once with `wasSignedOutOnPurpose()`.
 */
let deliberateSignOut = false;
export const wasSignedOutOnPurpose = (): boolean => {
  const was = deliberateSignOut;
  deliberateSignOut = false;
  return was;
};
/** How long sign-out waits for a call's hang-up to be answered (Polvo may still be writing it up). */
const SIGN_OUT_CALL_WAIT_MS = 2_000;
export const signOut = async () => {
  // A call going ends first, while its hang-up still has the session. The hang-up is on its way at
  // once and Polvo finishes it on its own, so its answer is waited for only briefly.
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    endLiveCall(),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SIGN_OUT_CALL_WAIT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
  await request<void>("/auth/sign-out", { method: "POST", space: false });
  deliberateSignOut = true;
};

export function useSetupStatus(enabled = true) {
  return useQuery({ queryKey: ["setup"], queryFn: () => getSetupStatus(), enabled });
}

/** "Check again": ask the host to look for the harness CLIs afresh, and keep what it found. */
export function useRecheckHarnesses() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => getSetupStatus({ recheck: true }),
    onSuccess: (status) => qc.setQueryData(["setup"], status),
  });
}

/** After setup, sign-in or sign-out nothing cached is true any more: start from a clean cache. */
function useAuthMutation<A, R>(fn: (a: A) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries() });
}

export const useSignIn = () => useAuthMutation(signIn);
export const useSignOut = () => useAuthMutation(signOut);

export interface CompleteSetupInput {
  setup: SetupInput;
  /** Sent to the first agent once everything exists. Empty = just open its chat. */
  firstMessage?: string;
}

export interface CompleteSetupResult extends SetupResult {
  /** The first agent's thread, when there is one. */
  threadId: string | null;
  /** Whether the first message went out; null when none was asked for. */
  sent: boolean | null;
}

/**
 * The end of the first run, as one step: create the owner and the space (once: AUTH-1), make the
 * new space the active one, find the first agent's thread and send the first message. A failure
 * after the owner exists (the thread, the message) never fails the whole thing: the owner is in.
 *
 * It leaves the query cache alone on purpose: refreshing "who is signed in" here would let the
 * auth guard redirect home before the hand-off to the first chat. The screen calls `useEnterApp()`
 * and then navigates, in the same tick.
 */
export function useCompleteSetup() {
  return useMutation({
    mutationFn: async ({ setup, firstMessage }: CompleteSetupInput) => {
      const res = await runSetup(setup);
      setActiveSpaceId(res.spaceId);
      let threadId: string | null = null;
      let sent: boolean | null = null;
      if (res.agentId) {
        try {
          // Its main chat, made here if setup did not make it.
          threadId = (await openAgentChat(res.agentId)).id;
        } catch {
          threadId = null;
        }
      }
      const text = firstMessage?.trim();
      if (threadId && text) {
        try {
          await sendThreadMessage(threadId, text);
          sent = true;
        } catch {
          sent = false;
        }
      }
      return { ...res, threadId, sent } satisfies CompleteSetupResult;
    },
  });
}

/**
 * Drop every cached answer (who is signed in, whether setup is needed, the spaces) without
 * telling the screens on show, so the next screen asks again and the one being left does not
 * react. Call it, then navigate, in the same tick.
 */
export function useEnterApp(): () => void {
  const qc = useQueryClient();
  return useCallback(() => qc.getQueryCache().clear(), [qc]);
}
