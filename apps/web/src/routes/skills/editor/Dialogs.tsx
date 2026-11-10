import { AgentAvatar, Button, Dialog, NavRow, RowGroup, Sheet, Switch } from "@polvo/ui";
import { Check } from "lucide-react";
import { useRef } from "react";

import type { Agent } from "../../../api";
import { agentSeed } from "../../../lib/agents";
import type { Change } from "./form";

/** Shown when the owner leaves with work that is not saved. Nothing is lost either way they choose. */
export function LeaveDialog({
  open,
  editing,
  name,
  onStay,
  onLeave,
  onDiscard,
}: {
  open: boolean;
  editing: boolean;
  name: string;
  onStay: () => void;
  onLeave: () => void;
  onDiscard: () => void;
}) {
  const stay = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onStay}
      size="sm"
      title={editing ? "Leave without saving?" : "Leave this skill half-written?"}
      description={
        editing
          ? `Your changes to ${name} are kept as a draft on this device. They come back the next time you edit it.`
          : "It is kept as a draft on this device. It will be here when you come back to New skill."
      }
      initialFocusRef={stay}
      footer={
        <>
          <Button variant="ghost" onClick={onDiscard}>
            Throw the draft away
          </Button>
          <Button onClick={onLeave}>Leave</Button>
          <Button ref={stay} variant="primary" onClick={onStay}>
            Keep editing
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}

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
              <div className="skill-editor__diff">
                {c.diff
                  .filter((l) => l.kind !== "same")
                  .map((l, i) => (
                    <p
                      key={i}
                      className={`skill-editor__diff-line skill-editor__diff-line--${l.kind}`}
                    >
                      <span className="skill-editor__sr">
                        {l.kind === "added" ? "Added: " : "Removed: "}
                      </span>
                      {l.text || " "}
                    </p>
                  ))}
              </div>
            ) : c.before !== undefined ? (
              <p className="skill-editor__change-body">
                <span className="skill-editor__was">{c.before || "empty"}</span>
                <span aria-hidden> → </span>
                <span className="skill-editor__sr"> changed to </span>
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
    <div
      className="skill-editor__saved"
      role="dialog"
      aria-modal="true"
      aria-label={`${name} is saved`}
    >
      <div className="skill-editor__saved-body">
        <span className="skill-editor__tick" aria-hidden>
          <Check />
        </span>
        <h2 className="skill-editor__saved-title">{name} is saved</h2>
        <p className="skill-editor__saved-line">
          {first
            ? `${given.length === 1 ? first.name : `${given.length} agents`} can pick it up whenever a task fits.`
            : "No agent has it yet. Give it to one and it can start using it."}
        </p>
        {first ? (
          <Button variant="primary" size="lg" autoFocus onClick={onChat}>
            Try it in a chat with {first.name}
          </Button>
        ) : (
          <Button variant="primary" size="lg" autoFocus onClick={() => onGiveOpen(true)}>
            Give it to an agent
          </Button>
        )}
        <div className="skill-editor__saved-more">
          {first ? (
            <Button variant="ghost" onClick={() => onGiveOpen(true)}>
              Give it to someone else
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onDone}>
            See the skill
          </Button>
        </div>
      </div>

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
    </div>
  );
}
