import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { AgentAvatar, Icon, NavRow, RowGroup } from "@polvo/ui";

import { forLine, memberNow, summary, type LiveOf, type Team } from "./model";

/**
 * The same team as a list: one row per agent, in the picture's order (those nobody asks first),
 * with the helpers it can ask as small octopuses. A tap opens the same sheet as the picture.
 * A choice next to the picture on every screen, and what a screen reader hears.
 */
export function TeamList({
  team,
  liveOf,
  onOpen,
}: {
  team: Team;
  /** What each agent is doing right now, when the app knows. */
  liveOf?: LiveOf;
  onOpen: (id: string) => void;
}) {
  const ordered = team.tiers.flat();
  return (
    <RowGroup title="Your team" className="team-list">
      {ordered.map((m) => {
        const helpers = team.helpersOf(m.id);
        const askers = team.workingFor(m.id);
        // Work handed over says who for; a run of your own is only the word "Working".
        const busyFor = askers.some((a) => a.kind === "agent") ? forLine(askers) : null;
        const now = memberNow(team, m, liveOf?.(m.id));
        // Its own state (working, needs you, failed, paused) is a word next to its name; a
        // hand-off in progress takes the line under it.
        const word = !busyFor && now.state !== "idle" ? now.word : null;
        return (
          <NavRow
            key={m.id}
            icon={<AgentAvatar seed={m.seed} size="md" state={now.state} />}
            label={
              <span className="team-list__name">
                {m.name}
                {m.helperOnly ? <span className="team-quiet-tag">helper only</span> : null}
                {word ? (
                  <span className={`team-quiet-tag team-word--${now.tone}`}>{word}</span>
                ) : null}
              </span>
            }
            description={
              <span className="team-list__line">
                {busyFor ? (
                  <span className="team-busy-word">{busyFor}</span>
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
            trailing={<Icon icon={PencilSimpleIcon} className="team-list__edit" />}
            onClick={() => onOpen(m.id)}
            className="team-list__row"
          />
        );
      })}
    </RowGroup>
  );
}

/** What the picture says, as plain sentences, for screen readers only. */
export function TeamSentences({ team, liveOf }: { team: Team; liveOf?: LiveOf }) {
  return (
    <ul className="polvo-sr-only" aria-label="Who can ask whom, in words">
      {team.tiers.flat().map((m) => (
        <li key={m.id}>{summary(team, m, liveOf?.(m.id))}</li>
      ))}
    </ul>
  );
}
