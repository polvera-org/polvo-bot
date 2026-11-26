import type { CapacityDto, OfficeDto } from "@polvo/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { CAPACITY_KEY } from "./orchestration";
import { spaceKey } from "./queryClient";

/**
 * The office: who is running right now, how many runs of each at once, and who each run works
 * for (`GET /api/office`, `apps/api/src/modules/office/office.routes.ts`; plan "office", "The
 * contract").
 *
 * The shape is `officeSchema` in `packages/shared/src/office.ts`. Only agents with running or
 * waiting runs are listed. `workingFor` names the owner as `{ kind: "owner", agentId: null,
 * name: "you" }`, then the agents that handed work over, by name. Runs of a routine or a channel
 * are counted but work for nobody listed.
 */
export type { OfficeAgentDto, OfficeAsker, OfficeDto } from "@polvo/shared";

export const getOffice = () => request<OfficeDto>("/office");

/** How often the office is read again while the page is open and the tab is visible. */
export const OFFICE_REFRESH_MS = 2000;

/**
 * The office of the active space, polled every 2 s while a screen that shows it is mounted.
 * react-query stops the poll while the tab is hidden (`refetchIntervalInBackground` is off) and
 * when the last screen using it unmounts. One key per space, so the picture and anything else
 * that reads it share one request.
 *
 * Each answer also carries the machine's run slots; they go into the sidebar's capacity cache so
 * its line and the office's header say the same numbers while the office is open.
 */
export function useOffice() {
  const spaceId = useActiveSpaceId();
  const qc = useQueryClient();
  return useQuery({
    queryKey: spaceKey(spaceId, "office"),
    queryFn: async () => {
      const office = await getOffice();
      qc.setQueryData<CapacityDto>(CAPACITY_KEY, office.capacity);
      return office;
    },
    enabled: spaceId !== null,
    refetchInterval: OFFICE_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}
