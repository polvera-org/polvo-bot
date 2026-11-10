import { useToast } from "@polvo/ui";
import { useCallback, useState } from "react";

import { useAgents, useUpdateAgent, type Agent, type Skill } from "../../api";
import { useFailureToast } from "../../lib/toasts";
import { usersOf } from "./lib";

/**
 * Who has a skill, and giving it or taking it away. A switch moves at once; the saved answer
 * replaces it when it arrives, and a failure puts it back with a "Try again" toast.
 */
export function useHolders(skill: Skill | undefined) {
  const agents = useAgents();
  const update = useUpdateAgent();
  const { toast } = useToast();
  const failed = useFailureToast();
  const [guess, setGuess] = useState<Record<string, boolean>>({});
  const [justGiven, setJustGiven] = useState<string | null>(null);

  const all = agents.data ?? [];
  const has = useCallback(
    (a: Agent) => guess[a.id] ?? (skill ? a.skills.includes(skill.id) : false),
    [guess, skill],
  );
  const holders = skill ? all.filter(has) : [];

  const set = useCallback(
    (agent: Agent, on: boolean) => {
      if (!skill) return;
      const sk = skill;
      function run() {
        const skills = on
          ? [...agent.skills.filter((id) => id !== sk.id), sk.id]
          : agent.skills.filter((id) => id !== sk.id);
        setGuess((g) => ({ ...g, [agent.id]: on }));
        update.mutate(
          { id: agent.id, patch: { skills } },
          {
            onSuccess: () => {
              if (on) setJustGiven(agent.id);
              toast({
                title: on
                  ? `${agent.name} now has ${sk.name}`
                  : `${agent.name} no longer has it`,
              });
            },
            onError: () => failed(`Couldn't change ${agent.name}.`, run),
            onSettled: () =>
              setGuess((g) => {
                const { [agent.id]: _gone, ...rest } = g;
                return rest;
              }),
          },
        );
      }
      run();
    },
    [skill, update, toast, failed],
  );

  return { agents, all, holders, has, set, justGiven };
}

/** Plain count of the agents that have a skill, from a loaded list. */
export const countUsers = (skillId: string, agents: readonly Agent[]) =>
  usersOf(skillId, agents).length;
