import { AgentAvatar, Button, Sheet } from "@polvo/ui";

import { Moment } from "../../../components/Moment";
import { LineDiff } from "../../../components/WritingHelp";
import { seedOf, type Change, type EditorForm } from "./form";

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
              <LineDiff lines={c.lines} onlyChanges />
            ) : (
              <p className="agent-editor__change-body">
                <span className="agent-editor__was">{c.before || "empty"}</span>
                <span aria-hidden> → </span>
                <span className="polvo-sr-only"> changed to </span>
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
  const name = form.name.trim();
  return (
    <Moment
      label={`Meet ${name}`}
      mark={<AgentAvatar seed={seedOf(form)} name={name} size="2xl" animated mood="playful" />}
      title={`Meet ${name}`}
      line={form.job.trim()}
      action={
        <Button variant="primary" size="lg" autoFocus onClick={onGo}>
          Say hello
        </Button>
      }
    />
  );
}
