import { Button } from "@polvo/ui";

import { useTeamDemo } from "../../api";
import { Disclosure } from "../../components/Disclosure";
import type { Team } from "./model";

/**
 * Only while the demo data is on: reach states that are hard to reach by hand. Gone with the
 * mock. To see a real hand-off instead, ask Lesson Writer (polvera) to "research" something.
 */
export function DemoStates({ team }: { team: Team }) {
  const demo = useTeamDemo();
  const first = team.lines.find((l) => !l.inUse) ?? null;
  const busy = team.lines.some((l) => l.inUse);
  const name = (id: string) => team.byId.get(id)?.name ?? "an agent";
  return (
    <Disclosure summary="Demo states" className="team-demo">
      <p className="team-sheet__muted">
        Demo data only. Try the states this screen can show, then look at the picture above.
      </p>
      <div className="team-demo__buttons">
        <Button loading={demo.isPending} onClick={() => demo.mutate({ scenario: "ready-made" })}>
          Add the eight ready-made agents
        </Button>
        {first ? (
          <Button
            onClick={() =>
              demo.mutate({
                scenario: "busy",
                fromAgentId: first.fromAgentId,
                toAgentId: first.toAgentId,
                seconds: 120,
              })
            }
          >
            Pretend {name(first.toAgentId)} is working for {name(first.fromAgentId)}
          </Button>
        ) : null}
        {busy ? (
          <Button variant="ghost" onClick={() => demo.mutate({ scenario: "calm" })}>
            Stop pretending
          </Button>
        ) : null}
      </div>
    </Disclosure>
  );
}
