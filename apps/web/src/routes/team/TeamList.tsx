import { AgentAvatar, NavRow, RowGroup } from "@polvo/ui";
import { Pencil } from "lucide-react";

import { summary, type Team } from "./model";

/**
 * The same team as a list: one row per agent, in the picture's order (those nobody asks first),
 * with the helpers it can ask as small octopuses. A tap opens the same sheet as the picture.
 * This is the phone's view, a choice on wider screens, and what a screen reader hears.
 */
export function TeamList({ team, onOpen }: { team: Team; onOpen: (id: string) => void }) {
  const ordered = team.tiers.flat();
  return (
    <RowGroup title="Your team" className="team-list">
      {ordered.map((m) => {
        const helpers = team.helpersOf(m.id);
        const busyFor = team.workingFor(m.id);
        return (
          <NavRow
            key={m.id}
            icon={<AgentAvatar seed={m.seed} size="md" state={busyFor ? "working" : "idle"} />}
            label={
              <span className="team-list__name">
                {m.name}
                {m.helperOnly ? <span className="team-quiet-tag">helper only</span> : null}
              </span>
            }
            description={
              <span className="team-list__line">
                {busyFor ? (
                  <span className="team-busy-word">Working for {busyFor.name}</span>
                ) : helpers.length ? (
                  <>
                    <span>Can ask</span>
                    <span className="team-faces" aria-hidden="true">
                      {helpers.slice(0, 4).map((h) => (
                        <AgentAvatar key={h.id} seed={h.seed} size="xs" />
                      ))}
                    </span>
                    <span className="team-list__names">
                      {helpers.map((h) => h.name).join(", ")}
                    </span>
                  </>
                ) : (
                  <span>Asks nobody yet</span>
                )}
              </span>
            }
            trailing={<Pencil className="team-list__edit" aria-hidden="true" />}
            onClick={() => onOpen(m.id)}
            className="team-list__row"
          />
        );
      })}
    </RowGroup>
  );
}

/** What the picture says, as plain sentences, for screen readers only. */
export function TeamSentences({ team }: { team: Team }) {
  return (
    <ul className="polvo-sr-only" aria-label="Who can ask whom, in words">
      {team.tiers.flat().map((m) => (
        <li key={m.id}>{summary(team, m)}</li>
      ))}
    </ul>
  );
}
