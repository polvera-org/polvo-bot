import { delegationRefusalSchema, type DelegationLine } from "@polvo/shared";
import { useToast } from "@polvo/ui";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, useReplaceEdges } from "../../api";
import { asLines, refusalWords, whyNot, type Team } from "./model";

/** The two agents that were just joined, for a moment of delight in the picture. */
export interface Joined {
  fromId: string;
  toId: string;
}

/** What went wrong, in the screen's words: the refusal with names when the API says why. */
function errorWords(err: unknown, team: Team): string {
  if (err instanceof ApiError) {
    const refusal = delegationRefusalSchema.safeParse(err.details);
    if (refusal.success)
      return refusalWords(refusal.data, (id) => team.byId.get(id)?.name ?? "an agent").full;
    if (err.code !== "unknown" && err.code !== "internal") return err.message;
  }
  return "Couldn't save that change. Check your connection and try again.";
}

/**
 * Every change to who can ask whom goes through here: applied at once (optimistic), said in a
 * toast with Undo, refused kindly before it is sent when the rules already say no.
 */
export function useTeamEdit(team: Team | null) {
  const replace = useReplaceEdges();
  const { toast } = useToast();
  const [joined, setJoined] = useState<Joined | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const celebrate = useCallback((j: Joined) => {
    setJoined(j);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setJoined(null), 1600);
  }, []);

  const apply = useCallback(
    (next: DelegationLine[], said: string, after?: () => void) => {
      if (!team) return;
      const before = asLines(team.lines);
      replace.mutate(next, {
        onSuccess: () => {
          after?.();
          toast({
            title: said,
            action: {
              label: "Undo",
              onClick: () =>
                replace.mutate(before, {
                  onError: (err) => toast({ title: errorWords(err, team), variant: "danger" }),
                }),
            },
          });
        },
        onError: (err) => toast({ title: errorWords(err, team), variant: "danger" }),
      });
    },
    [replace, team, toast],
  );

  /** Let `fromId` ask `toId`. Returns false (and says why) when the rules refuse it. */
  const add = useCallback(
    (fromId: string, toId: string): boolean => {
      if (!team || team.has(fromId, toId)) return false;
      const no = whyNot(team, fromId, toId);
      if (no) {
        toast({ title: no.full, variant: "warning" });
        return false;
      }
      const from = team.byId.get(fromId)?.name ?? "The agent";
      const to = team.byId.get(toId)?.name ?? "the helper";
      apply(
        [...asLines(team.lines), { fromAgentId: fromId, toAgentId: toId }],
        `${from} can now ask ${to}.`,
        () => celebrate({ fromId, toId }),
      );
      return true;
    },
    [apply, celebrate, team, toast],
  );

  /** Stop `fromId` asking `toId`. Refused, with the reason, while the helper is working on it. */
  const remove = useCallback(
    (fromId: string, toId: string): boolean => {
      if (!team || !team.has(fromId, toId)) return false;
      if (team.inUse(fromId, toId)) {
        toast({
          title: refusalWords(
            { reason: "in_use", path: [fromId, toId] },
            (id) => team.byId.get(id)?.name ?? "an agent",
          ).full,
          variant: "warning",
        });
        return false;
      }
      const from = team.byId.get(fromId)?.name ?? "The agent";
      const to = team.byId.get(toId)?.name ?? "the helper";
      apply(
        asLines(team.lines).filter((l) => !(l.fromAgentId === fromId && l.toAgentId === toId)),
        `${from} can no longer ask ${to}.`,
      );
      return true;
    },
    [apply, team, toast],
  );

  /** Add the suggested lines; the owner's own lines stay. */
  const addMany = useCallback(
    (lines: DelegationLine[], said: string) => {
      if (!team) return;
      const next = asLines(team.lines);
      for (const l of lines)
        if (!team.has(l.fromAgentId, l.toAgentId))
          next.push({ fromAgentId: l.fromAgentId, toAgentId: l.toAgentId });
      apply(next, said);
    },
    [apply, team],
  );

  /** Remove every line, except those in use (said in the message). */
  const clear = useCallback(() => {
    if (!team) return;
    const stay = team.lines.filter((l) => l.inUse);
    apply(
      asLines(stay),
      stay.length
        ? "Cleared. Work being handed over right now stays allowed until it's done."
        : "Cleared. Nobody hands work to anyone now.",
    );
  }, [apply, team]);

  return { add, remove, addMany, clear, joined, saving: replace.isPending };
}

export type TeamEdit = ReturnType<typeof useTeamEdit>;
