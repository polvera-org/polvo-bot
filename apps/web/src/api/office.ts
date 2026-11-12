import type { CapacityDto } from "@polvo/shared";
import { useQuery } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { spaceKey } from "./queryClient";

/**
 * The office: who is running right now, how many runs of each at once, and who each run works
 * for (`GET /api/office`, plan "office", "The contract").
 *
 * Mirrors `officeSchema` in `packages/shared/src/office.ts`, which the API step adds. Until it
 * lands the type lives here with the same fields, so wiring is a swap of this import.
 */
export interface OfficeAsker {
  /** `owner`: a run you started. `agent`: a run another agent handed over. */
  kind: "owner" | "agent";
  /** The asking agent; null for you. */
  agentId: string | null;
  name: string;
}
export interface OfficeAgentDto {
  agentId: string;
  /** Runs in a slot now. */
  running: number;
  /** Runs queued for a slot. */
  waiting: number;
  workingFor: OfficeAsker[];
}
export interface OfficeDto {
  /** Only agents with running or waiting runs. */
  agents: OfficeAgentDto[];
  /** The same numbers as `GET /api/instance/capacity`. */
  capacity: CapacityDto;
}

export const getOffice = () => request<OfficeDto>("/office");

/** How often the office is read again while the page is open and the tab is visible. */
export const OFFICE_REFRESH_MS = 2000;

/**
 * The office of the active space. Polled every 2 s; react-query stops the poll while the tab is
 * hidden (`refetchIntervalInBackground` is off) and when the page unmounts.
 */
export function useOffice() {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "office"),
    queryFn: getOffice,
    enabled: spaceId !== null,
    refetchInterval: OFFICE_REFRESH_MS,
  });
}
