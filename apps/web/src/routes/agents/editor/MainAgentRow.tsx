import { Badge, Button, ConfirmDialog, useToast } from "@polvo/ui";
import { useState } from "react";

import { ApiError, useAgent, useAgents, useMakeMainAgent, useSpaceSettings } from "../../../api";
import type { EditorForm } from "./form";

/**
 * The space's main agent, beside Can lead: the main agent says so; any other saved agent with
 * direct chat can be made the main agent, after a confirmation that says what changes.
 */
export function MainAgentRow({
  agentId,
  form,
  onChange,
}: {
  agentId: string;
  form: EditorForm;
  onChange: (patch: Partial<EditorForm>) => void;
}) {
  const agent = useAgent(agentId).data;
  const agents = useAgents().data ?? [];
  const mainId = useSpaceSettings().data?.mainAgentId ?? null;
  const make = useMakeMainAgent();
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);

  if (!agent) return null;
  if (mainId === agent.id)
    return (
      <div className="agent-editor__main">
        <Badge variant="accent">Main agent</Badge>
        <p className="agent-editor__muted">
          Routines and channels ask it, and new team members join under it.
        </p>
      </div>
    );
  // The saved agent, not the draft: the server refuses one with direct chat off.
  if (!agent.directChat) return null;

  const current = agents.find((a) => a.id === mainId);
  const confirm = async () => {
    try {
      const made = await make.mutateAsync(agent.id);
      // The draft takes what the server changed, so a later save does not undo it: only the
      // skills the server added, so a saved skill removed in the draft stays removed.
      const added = made.skills.filter(
        (id) => !agent.skills.includes(id) && !form.skills.includes(id),
      );
      onChange({ canLead: true, skills: [...form.skills, ...added] });
      setAsking(false);
      toast({ title: `${agent.name} is the main agent`, variant: "success" });
    } catch (err) {
      toast({
        title: `Couldn't make ${agent.name} the main agent`,
        ...(err instanceof ApiError ? { description: err.message } : {}),
        variant: "danger",
      });
    }
  };

  return (
    <>
      <div className="agent-editor__aside">
        <Button variant="ghost" size="sm" onClick={() => setAsking(true)}>
          Make main agent
        </Button>
      </div>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => void confirm()}
        loading={make.isPending}
        tone="primary"
        title={`Make ${agent.name} the main agent?`}
        description={`Routines and channels will ask ${agent.name}. Can lead turns on and it gets the main agent's skills${current ? `; ${current.name} keeps its own` : ""}.`}
        confirmLabel="Make main agent"
      />
    </>
  );
}
