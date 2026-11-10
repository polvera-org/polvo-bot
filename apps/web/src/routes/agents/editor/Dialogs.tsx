import { AgentAvatar, Button, Dialog, Sheet } from "@polvo/ui";
import { useRef } from "react";

import { seedOf, type Change, type EditorForm } from "./form";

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
      title={editing ? "Leave without saving?" : "Leave this agent half-made?"}
      description={
        editing
          ? `Your changes to ${name} are kept as a draft on this device. They come back the next time you edit it.`
          : "It is kept as a draft on this device. It will be here when you come back to New agent."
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

/** What changed since the saved agent, in words. Instructions show line by line. */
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
      description="Compared with the saved agent. Nothing is saved until you press Save."
      footer={
        <Button variant="primary" onClick={onClose}>
          Back to editing
        </Button>
      }
    >
      <ul className="agent-editor__changes">
        {changes.map((c) => (
          <li key={c.key} className="agent-editor__change">
            <h3 className="agent-editor__change-title">{c.label}</h3>
            {c.lines ? (
              <div className="agent-editor__diff">
                {c.lines
                  .filter((l) => l.kind !== "same")
                  .map((l, i) => (
                    <p
                      key={i}
                      className={`agent-editor__diff-line agent-editor__diff-line--${l.kind}`}
                    >
                      <span className="agent-editor__sr">
                        {l.kind === "added" ? "Added: " : "Removed: "}
                      </span>
                      {l.text || " "}
                    </p>
                  ))}
              </div>
            ) : (
              <p className="agent-editor__change-body">
                <span className="agent-editor__was">{c.before || "empty"}</span>
                <span aria-hidden> → </span>
                <span className="agent-editor__sr"> changed to </span>
                <strong>{c.after || "empty"}</strong>
              </p>
            )}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

/** The moment after Create: the new teammate says hello, then you are in its chat. */
export function MeetMoment({ form, onGo }: { form: EditorForm; onGo: () => void }) {
  return (
    <div
      className="agent-editor__meet"
      role="dialog"
      aria-modal="true"
      aria-label={`Meet ${form.name.trim()}`}
    >
      <div className="agent-editor__meet-body">
        <div className="agent-editor__meet-avatar">
          <AgentAvatar
            seed={seedOf(form)}
            name={form.name.trim()}
            size="2xl"
            animated
            mood="playful"
          />
        </div>
        <h2 className="agent-editor__meet-title">Meet {form.name.trim()}</h2>
        <p className="agent-editor__meet-line">{form.job.trim()}</p>
        <Button variant="primary" size="lg" autoFocus onClick={onGo}>
          Say hello
        </Button>
      </div>
    </div>
  );
}
