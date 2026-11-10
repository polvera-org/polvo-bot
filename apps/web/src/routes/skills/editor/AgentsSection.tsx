import { AgentAvatar, Banner, Button, NavRow, RowGroup, Switch } from "@polvo/ui";

import type { Agent } from "../../../api";
import { agentSeed } from "../../../lib/agents";
import { Section } from "../../../components/Section";

/** Who uses it: a switch per agent. A new skill is not left orphaned. */
export function AgentsSection({
  agents,
  attached,
  editing,
  onChange,
}: {
  agents: {
    data: Agent[] | undefined;
    isPending: boolean;
    isError: boolean;
    refetch: () => unknown;
  };
  attached: string[];
  editing: boolean;
  onChange: (ids: string[]) => void;
}) {
  const all = agents.data ?? [];
  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...attached, id] : attached.filter((x) => x !== id));
  return (
    <Section
      id="skill-agents"
      title="Who uses it"
      description={
        editing
          ? "The agents that have this skill. Switch one on or off; it takes effect the next time they start work."
          : "Give it to the agents that should follow it. You can change this any time."
      }
    >
      {agents.isError ? (
        <Banner
          tone="danger"
          title="Couldn't load your agents."
          action={
            <Button size="sm" onClick={() => void agents.refetch()}>
              Try again
            </Button>
          }
        />
      ) : all.length === 0 && !agents.isPending ? (
        <p className="skill-editor__muted">
          You have no agents yet. Make one, and give it this skill from its page.
        </p>
      ) : (
        <RowGroup>
          {all.map((a) => (
            <NavRow
              key={a.id}
              icon={<AgentAvatar seed={agentSeed(a)} size="sm" />}
              label={a.name}
              description={a.job}
              trailing={
                <Switch
                  aria-label={`Give it to ${a.name}`}
                  checked={attached.includes(a.id)}
                  onCheckedChange={(on) => toggle(a.id, on)}
                />
              }
            />
          ))}
        </RowGroup>
      )}
    </Section>
  );
}
