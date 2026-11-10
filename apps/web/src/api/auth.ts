import type {
  MeResult,
  SetupInput,
  SetupResult,
  SetupStatus,
  SignInInput,
  User,
} from "@polvo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError, request } from "./client";

export type { SetupStatus, User };

/**
 * The single owner. `GET /me` answers the owner, or 401 when nobody is signed in; the guard then
 * sends a fresh install to `/welcome` and everyone else to `/sign-in`.
 */
export const getMe = async (): Promise<User | null> => {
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
export const getSetupStatus = () => request<SetupStatus>("/setup", { space: false });
export const runSetup = (body: SetupInput) =>
  request<SetupResult>("/setup", { method: "POST", body, space: false });
export const signIn = (body: SignInInput) =>
  request<MeResult>("/auth/sign-in", { method: "POST", body, space: false });
export const signOut = () => request<void>("/auth/sign-out", { method: "POST", space: false });

export function useSetupStatus(enabled = true) {
  return useQuery({ queryKey: ["setup"], queryFn: getSetupStatus, enabled });
}

/** After setup, sign-in or sign-out nothing cached is true any more: start from a clean cache. */
function useAuthMutation<A, R>(fn: (a: A) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries() });
}

export const useRunSetup = () => useAuthMutation(runSetup);
export const useSignIn = () => useAuthMutation(signIn);
export const useSignOut = () => useAuthMutation(signOut);
