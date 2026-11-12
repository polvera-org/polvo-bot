import { useCallback } from "react";

import { useThreads } from "../../api";
import { useAgentStatus } from "../../api/agentProfile";
import { presenceOf } from "../agents/profileText";
import type { LiveOf } from "./model";

/**
 * What each agent is doing right now, from its main chat and whether it can work: needs you,
 * failed, paused. Runs anywhere else (a child chat, a hand-off) come from the office
 * (`useOffice`), which `buildTeam` reads first; this is the fallback for the rest.
 */
export function useLiveOf(): LiveOf {
  const threads = useThreads().data;
  const statuses = useAgentStatus().data;
  return useCallback<LiveOf>(
    (id) => {
      const thread = threads?.find(
        (t) => t.kind === "agent" && t.agentId === id && t.isDefault !== false,
      );
      const readiness = statuses?.find((s) => s.agentId === id)?.readiness;
      if (!thread && !readiness) return undefined;
      const { avatar, line } = presenceOf(thread, readiness);
      return { state: avatar, line };
    },
    [threads, statuses],
  );
}

/** The path of an agent's main chat, or its profile while its chat is not known. */
export function useMainChatOf(): (agentId: string) => string {
  const threads = useThreads().data;
  return useCallback(
    (agentId) => {
      const t = threads?.find(
        (x) => x.kind === "agent" && x.agentId === agentId && x.isDefault !== false,
      );
      return t ? `/chat/${t.id}` : `/agents/${agentId}`;
    },
    [threads],
  );
}
