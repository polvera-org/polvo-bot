import type {
  PrereleaseListDto,
  UpdateInfoDto,
  UpdateRequestInput,
  UpdateStartResult,
  UpdateStatusDto,
} from "@polvo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { ApiError, request } from "./client";

/* ---- updates: this install's version, what is out, and updating from the app (install owner only) ---- */

export type UpdateInfo = UpdateInfoDto;
export type UpdateJob = UpdateStatusDto;
export type PrereleaseList = PrereleaseListDto;

/** While an update runs, the page asks this often (design 7.4). */
export const UPDATE_POLL_MS = 3_000;

const INFO_KEY = ["update-info"] as const;
const PRERELEASES_KEY = ["update-prereleases"] as const;

const refreshQuery = (refresh: boolean) => (refresh ? { refresh: "1" } : undefined);

export const getUpdateInfo = (o: { refresh?: boolean } = {}) =>
  request<UpdateInfo>("/instance/update", { space: false, query: refreshQuery(o.refresh === true) });
export const getPrereleases = (o: { refresh?: boolean } = {}) =>
  request<PrereleaseList>("/instance/update/prereleases", { space: false, query: refreshQuery(o.refresh === true) });
export const startUpdate = (body: UpdateRequestInput) =>
  request<UpdateStartResult>("/instance/update", { method: "POST", space: false, body });

const runs = (d: UpdateInfo | undefined): boolean => d?.job?.state === "running";

/**
 * systemd stops the helper after this long (`TimeoutStartSec=60min` on `polvo-update.service`), so
 * a status still "running" that has not moved for longer is one the helper will never finish: the
 * host rebooted or the helper was killed mid-update.
 */
export const STALE_AFTER_MS = 60 * 60_000;

/**
 * The minutes the helper's running status has not moved, once past `STALE_AFTER_MS`; null
 * otherwise. A request the helper has not taken yet is not counted: the page has its own hint
 * for that, and keeps asking until the helper takes it.
 */
export function staleMinutes(d: UpdateInfo | undefined, now = Date.now()): number | null {
  if (!d || d.request !== null || d.job?.state !== "running") return null;
  const still = now - Date.parse(d.job.updatedAt);
  return Number.isNaN(still) || still < STALE_AFTER_MS ? null : Math.round(still / 60_000);
}

/**
 * What runs and what is out. While the job runs it asks every few seconds, and a failed ask is
 * not retried: the last answer (still running) stays, so the page says "Polvo is restarting" while
 * the server is replaced, and keeps asking until the new one answers. A running status that has
 * not moved past `STALE_AFTER_MS` is not asked for again ("Check again" still asks).
 */
export const useUpdateInfo = () => {
  const qc = useQueryClient();
  return useQuery({
    queryKey: INFO_KEY,
    queryFn: () => getUpdateInfo(),
    staleTime: 30_000,
    retry: (count, err) =>
      !runs(qc.getQueryData<UpdateInfo>(INFO_KEY)) &&
      !(err instanceof ApiError && err.status >= 400 && err.status < 500) &&
      count < 2,
    refetchInterval: (q) => (runs(q.state.data) && staleMinutes(q.state.data) === null ? UPDATE_POLL_MS : false),
  });
};

/** The version branches' builds; only asked once the owner shows pre-releases. */
export const usePrereleases = (enabled: boolean) =>
  useQuery({ queryKey: PRERELEASES_KEY, queryFn: () => getPrereleases(), enabled, staleTime: 60_000 });

/** "Check again": both looks, past the server's cache (which allows it once a minute). */
export function useCheckUpdatesAgain(): () => Promise<void> {
  const qc = useQueryClient();
  return useCallback(async () => {
    const info = getUpdateInfo({ refresh: true }).then((d) => qc.setQueryData(INFO_KEY, d));
    const pre = qc.getQueryState(PRERELEASES_KEY)
      ? getPrereleases({ refresh: true }).then((d) => qc.setQueryData(PRERELEASES_KEY, d))
      : Promise.resolve();
    await Promise.all([info, pre]);
  }, [qc]);
}

/** Ask the server's helper to update; the job comes back running, and the page polls from there. */
export function useStartUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: startUpdate,
    onSuccess: ({ job }) => {
      qc.setQueryData<UpdateInfo>(INFO_KEY, (old) => (old ? { ...old, job } : old));
      void qc.invalidateQueries({ queryKey: INFO_KEY });
    },
  });
}
