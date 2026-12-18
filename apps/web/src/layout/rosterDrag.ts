import { useToast } from "@polvo/ui";

import { errorMessage, lastChatOf, useOpenAgentChat, type Agent, type Thread } from "../api";
import type { ContentDrag } from "./panes/dragState";
import { useContentDrag } from "./panes/useContentDrag";

/** The roster's rows as the list draws them: an agent with a main chat, or one without yet. */
export interface RosterRow {
  id: string;
  label: string;
  main?: Thread;
  agent?: Agent;
}

type Point = { x: number; y: number };

/**
 * Carrying an agent's row onto the stage (desktop, #824): what `Reorderable` takes as
 * `onDragMove` and `onDropOutside`, from the rows and each agent's other chats. A row carries the
 * chat a plain click opens (the owner's last, else the main one), kept where else it is open. An
 * agent with no chat yet carries none: its chat is made only when the drop lands, so a hover or a
 * cancelled drag asks for nothing, and a refusal is said in a toast. Call the hook with the other
 * hooks of the list; the function it returns needs the rows, read after the list has loaded.
 */
export function useRosterDrag() {
  const carry = useContentDrag();
  const { mutateAsync: openAgentChat } = useOpenAgentChat();
  const { toast } = useToast();
  return (
    rows: readonly RosterRow[],
    othersOf: ReadonlyMap<string, readonly Thread[]>,
  ): {
    onDragMove?: (id: string, point: Point | null) => void;
    onDropOutside?: (id: string, point: Point) => void;
  } => {
    if (!carry.desktop) return {};
    const carried = (id: string): ContentDrag | null => {
      const row = rows.find((r) => r.id === id);
      if (!row) return null;
      const t = row.main;
      if (!t) return { kind: "content", content: null, label: row.label };
      const live = t.kind === "agent" && !t.agentDeleted && t.agentId != null;
      const agentId = t.agentId ?? "";
      const last = live ? lastChatOf([t, ...(othersOf.get(agentId) ?? [])], agentId) : undefined;
      return { kind: "content", content: last?.id ?? t.id, label: row.label };
    };
    return {
      onDragMove: (id, point) => {
        const source = carried(id);
        if (source) carry.move(source, point);
      },
      onDropOutside: (id, point) => {
        const source = carried(id);
        if (!source) return;
        const agent = rows.find((r) => r.id === id)?.agent;
        carry.drop(source, point, {
          keep: true,
          ...(agent
            ? {
                make: () =>
                  openAgentChat(agent.id).then(
                    (t) => t.id,
                    (err: unknown) => {
                      toast({
                        title: errorMessage(err, "Couldn't open the chat. Try again."),
                        variant: "danger",
                      });
                      return null;
                    },
                  ),
              }
            : {}),
        });
      },
    };
  };
}
