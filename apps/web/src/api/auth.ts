import type { MeResult, User } from "@polvo/shared";
import { useQuery } from "@tanstack/react-query";

import { ApiError, request } from "./client";

export type { User };

/**
 * Single signed-in owner (v1 has no sign-in pages). `GET /me` answers the owner, or 401 when the
 * host session is missing; the shell then shows a "signed out" banner instead of the app.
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
