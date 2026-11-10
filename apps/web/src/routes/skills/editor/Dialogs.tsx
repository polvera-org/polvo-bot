import { AgentAvatar, Button, NavRow, RowGroup, Sheet, Switch } from "@polvo/ui";

import type { Agent } from "../../../api";
import { Moment } from "../../../components/Moment";
import { LineDiff } from "../../../components/WritingHelp";
import { agentSeed } from "../../../lib/agents";
import type { Change } from "./form";

/** What changed since the saved skill, in words. The writing shows line by line. */
export function ChangesSheet({
  open,
  changes,
  onClose,
}: {
  open: boolean;
  changes: Change[];
  onClose: () => void;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="What you changed"
      description="Compared with the saved skill. Nothing is saved until you press Save."
      footer={
        <Button variant="primary" onClick={onClose}>
          Back to editing
        </Button>
      }
    >
      <ul className="skill-editor__changes">
        {changes.map((c) => (
          <li key={c.key}>
            <h3 className="skill-editor__change-title">{c.title}</h3>
            {c.diff ? (
              <LineDiff lines={c.diff} onlyChanges />
            ) : c.before !== undefined ? (
              <p className="skill-editor__change-body">
                <span className="skill-editor__was">{c.before || "empty"}</span>
                <span aria-hidden> → </span>
                <span className="polvo-sr-only"> changed to </span>
                <strong>{c.after || "empty"}</strong>
              </p>
            ) : (
              <p className="skill-editor__change-body">
                <strong>{c.after}</strong>
              </p>
            )}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

/**
 * The moment after a new skill is saved: a tick pops in, and the next step is obvious. Giving it
 * to an agent happens in a sheet from here (so nothing is left orphaned), then "Try it in a chat".
 */
export function SavedMoment({
  name,
  agents,
  given,
  giveOpen,
  onGiveOpen,
  onToggle,
  onChat,
  onDone,
}: {
  name: string;
  agents: Agent[];
  given: string[];
  giveOpen: boolean;
  onGiveOpen: (open: boolean) => void;
  onToggle: (agentId: string, on: boolean) => void;
  onChat: () => void;
  onDone: () => void;
}) {
  const first = agents.find((a) => given.includes(a.id));
  return (
    <Moment
      label={`${name} is saved`}
      title={`${name} is saved`}
      line={
        first
          ? `${given.length === 1 ? first.name : `${given.length} agents`} can pick it up whenever a task fits.`
          : "No agent has it yet. Give it to one and it can start using it."
      }
      action={
        first ? (
          <Button variant="primary" size="lg" autoFocus onClick={onChat}>
            Try it in a chat with {first.name}
          </Button>
        ) : (
          <Button variant="primary" size="lg" autoFocus onClick={() => onGiveOpen(true)}>
            Give it to an agent
          </Button>
        )
      }
      more={
        <>
          {first ? (
            <Button variant="ghost" onClick={() => onGiveOpen(true)}>
              Give it to someone else
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onDone}>
            See the skill
          </Button>
        </>
      }
    >
      <Sheet
        open={giveOpen}
        onClose={() => onGiveOpen(false)}
        title="Give it to an agent"
        description="They will follow it from their next piece of work."
        footer={
          <Button variant="primary" onClick={() => onGiveOpen(false)}>
            Done
          </Button>
        }
      >
        <RowGroup>
          {agents.map((a) => (
            <NavRow
              key={a.id}
              icon={<AgentAvatar seed={agentSeed(a)} size="sm" />}
              label={a.name}
              description={a.job}
              trailing={
                <Switch
                  aria-label={`Give it to ${a.name}`}
                  checked={given.includes(a.id)}
                  onCheckedChange={(on) => onToggle(a.id, on)}
                />
              }
            />
          ))}
        </RowGroup>
      </Sheet>
    </Moment>
  );
}
