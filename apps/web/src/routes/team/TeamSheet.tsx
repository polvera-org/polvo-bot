import { ArrowLeftIcon } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { IdentificationCardIcon } from "@phosphor-icons/react/dist/csr/IdentificationCard";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { UsersIcon } from "@phosphor-icons/react/dist/csr/Users";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { AgentAvatar, Button, Icon, IconButton, NavRow, RowGroup, Sheet } from "@polvo/ui";
import { useNavigate } from "react-router";

import {
  askedBySentence,
  canAskSentence,
  forSentence,
  whyNot,
  type Member,
  type Team,
} from "./model";
import type { TeamEdit } from "./useTeamEdit";

/** What the sheet shows: pick who needs a helper, one agent, or the helper picker for one agent. */
export type SheetView =
  { kind: "choose" } | { kind: "agent"; id: string } | { kind: "pick"; id: string };

/**
 * The one place a line is changed (besides dragging on a wide screen). A sheet, because it is a
 * short task that belongs to the picture under it. Its views replace each other; a sheet never
 * opens another sheet.
 */
export function TeamSheet({
  team,
  edit,
  view,
  onView,
  onClose,
}: {
  team: Team;
  edit: TeamEdit;
  view: SheetView | null;
  onView: (v: SheetView) => void;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const member = view && view.kind !== "choose" ? team.byId.get(view.id) : undefined;
  // The agent was deleted while its sheet was open: nothing to show.
  const open = view !== null && (view.kind === "choose" || member !== undefined);

  let title = "";
  let description: string | undefined;
  let body = null;
  let footer = null;

  if (view?.kind === "choose") {
    title = "Add a helper";
    description = "First, who needs one?";
    body = (
      <RowGroup title="Who needs a helper?" className="team-sheet__group">
        {team.members.map((m) => (
          <NavRow
            key={m.id}
            icon={<AgentAvatar seed={m.seed} size="md" />}
            label={m.name}
            description={
              team.helpersOf(m.id).length ? canAskSentence(team, m) : m.job || "No job line yet"
            }
            onClick={() => onView({ kind: "pick", id: m.id })}
          />
        ))}
      </RowGroup>
    );
  } else if (view?.kind === "agent" && member) {
    title = member.name;
    description = member.job || undefined;
    body = <AgentView team={team} edit={edit} member={member} onView={onView} />;
    footer = (
      <>
        <Button
          variant="ghost"
          leadingIcon={<Icon icon={IdentificationCardIcon} />}
          onClick={() => {
            onClose();
            void navigate(`/agents/${member.id}`);
          }}
        >
          Open profile
        </Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </>
    );
  } else if (view?.kind === "pick" && member) {
    title = `Who can ${member.name} ask?`;
    description = "Tap to add or remove. Each change saves at once.";
    body = (
      <Picker
        team={team}
        edit={edit}
        member={member}
        onBack={() => onView({ kind: "agent", id: member.id })}
      />
    );
    footer = (
      <Button variant="primary" onClick={() => onView({ kind: "agent", id: member.id })}>
        Done
      </Button>
    );
  }

  return (
    <Sheet open={open} onClose={onClose} title={title} description={description} footer={footer}>
      <div className="team-sheet">{body}</div>
    </Sheet>
  );
}

function AgentView({
  team,
  edit,
  member,
  onView,
}: {
  team: Team;
  edit: TeamEdit;
  member: Member;
  onView: (v: SheetView) => void;
}) {
  const helpers = team.helpersOf(member.id);
  const askers = team.askersOf(member.id);
  const servingFor = team.workingFor(member.id);
  const busyFor = servingFor.length > 0;
  const others = team.members.length - 1;

  return (
    <>
      <div className="team-sheet__hero">
        <AgentAvatar
          seed={member.seed}
          name={member.name}
          size={72}
          state={busyFor ? "working" : "idle"}
          animated
        />
        <div className="team-sheet__hero-text">
          <p className="team-sheet__sentence">{canAskSentence(team, member)}</p>
          <p className="team-sheet__muted">{askedBySentence(team, member)}</p>
          {busyFor ? <p className="team-sheet__busy">{forSentence(servingFor)}</p> : null}
        </div>
      </div>

      <RowGroup
        title={`${member.name} can ask`}
        className="team-sheet__group"
        note={
          helpers.length
            ? `${member.name} hands over one task at a time and gets a report back. You see it in ${member.name}'s chat. A helper never gets more access than ${member.name} has.`
            : undefined
        }
      >
        {helpers.map((h) => {
          const busy = team.inUse(member.id, h.id);
          return (
            <NavRow
              key={h.id}
              icon={<AgentAvatar seed={h.seed} size="md" state={busy ? "working" : "idle"} />}
              label={h.name}
              description={
                busy ? (
                  <span className="team-busy-word">Working on a task from {member.name}</span>
                ) : (
                  h.job || undefined
                )
              }
              trailing={
                <IconButton
                  icon={<Icon icon={XIcon} />}
                  size="sm"
                  aria-label={`Stop ${member.name} asking ${h.name}`}
                  onClick={() => edit.remove(member.id, h.id)}
                />
              }
            />
          );
        })}
        {others > 0 ? (
          <NavRow
            icon={<Icon icon={PlusIcon} />}
            label={helpers.length ? "Add another helper" : "Add a helper"}
            description={`Pick who ${member.name} may hand work to`}
            onClick={() => onView({ kind: "pick", id: member.id })}
          />
        ) : (
          <NavRow
            icon={<Icon icon={UsersIcon} />}
            label="Nobody else to ask yet"
            description="Add another agent first, then come back here."
          />
        )}
      </RowGroup>

      {askers.length ? (
        <RowGroup
          title={`Who can ask ${member.name}`}
          className="team-sheet__group"
          note={`When ${member.name} helps, it works with the access of the agent that asked, or less.`}
        >
          {askers.map((a) => {
            const busy = team.inUse(a.id, member.id);
            return (
              <NavRow
                key={a.id}
                icon={<AgentAvatar seed={a.seed} size="md" />}
                label={a.name}
                description={
                  busy ? (
                    <span className="team-busy-word">{member.name} is working on its task</span>
                  ) : (
                    a.job || undefined
                  )
                }
                trailing={
                  <IconButton
                    icon={<Icon icon={XIcon} />}
                    size="sm"
                    aria-label={`Stop ${a.name} asking ${member.name}`}
                    onClick={() => edit.remove(a.id, member.id)}
                  />
                }
              />
            );
          })}
        </RowGroup>
      ) : null}

      {member.helperOnly ? (
        <p className="team-sheet__muted">
          {member.name} isn't in your chats: only other agents talk to it. You can change that in
          its settings.
        </p>
      ) : null}
    </>
  );
}

function Picker({
  team,
  edit,
  member,
  onBack,
}: {
  team: Team;
  edit: TeamEdit;
  member: Member;
  onBack: () => void;
}) {
  const others = team.members.filter((m) => m.id !== member.id);
  return (
    <>
      <div className="team-sheet__back">
        <IconButton
          icon={<Icon icon={ArrowLeftIcon} />}
          aria-label={`Back to ${member.name}`}
          onClick={onBack}
        />
        <AgentAvatar seed={member.seed} size="sm" />
        <span>{canAskSentence(team, member)}</span>
      </div>
      <ul className="team-choices" aria-label={`Helpers for ${member.name}`}>
        {others.map((o) => {
          const on = team.has(member.id, o.id);
          const no = on ? null : whyNot(team, member.id, o.id);
          const busy = on && team.inUse(member.id, o.id);
          return (
            <li key={o.id}>
              <button
                type="button"
                className="team-choice"
                aria-pressed={on}
                aria-disabled={no ? true : undefined}
                data-on={on || undefined}
                onClick={() => {
                  if (no) return;
                  if (on) edit.remove(member.id, o.id);
                  else edit.add(member.id, o.id);
                }}
              >
                <AgentAvatar seed={o.seed} size="md" mood={on ? "happy" : undefined} />
                <span className="team-choice__text">
                  <span className="team-choice__name">
                    {o.name}
                    {o.helperOnly ? <span className="team-quiet-tag">helper only</span> : null}
                  </span>
                  <span className="team-choice__line">
                    {no ? (
                      <span className="team-choice__why">{no.full}</span>
                    ) : busy ? (
                      <span className="team-busy-word">Working on a task from {member.name}</span>
                    ) : (
                      o.job || "No job line yet"
                    )}
                  </span>
                </span>
                <span className="team-choice__mark" aria-hidden="true">
                  {on ? (
                    <Icon icon={CheckIcon} size={20} />
                  ) : no ? null : (
                    <Icon icon={PlusIcon} size={20} />
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
