import { AgentAvatar, Select } from "@polvo/ui";
import { useMemo } from "react";

import type { Agent } from "../../api";
import { agentSeed } from "../../lib/agents";

export interface AgentPickerProps {
  /** Chattable agents, in display order. */
  agents: readonly Agent[];
  value: Agent;
  onChange: (agent: Agent) => void;
  disabled?: boolean;
}

/**
 * "Who am I talking to?" for a new chat: the agent's face and name, a quiet dropdown when there
 * is a choice. With a single agent it is a plain label: a menu of one is a dead control.
 */
export function AgentPicker({ agents, value, onChange, disabled = false }: AgentPickerProps) {
  const options = useMemo(
    () =>
      agents.map((a) => ({
        value: a.id,
        label: a.name,
        icon: <AgentAvatar seed={agentSeed(a)} size="xs" />,
      })),
    [agents],
  );

  if (agents.length < 2) {
    return (
      <span className="agent-picker agent-picker--static">
        <AgentAvatar seed={agentSeed(value)} size="xs" />
        <span className="agent-picker__name">{value.name}</span>
      </span>
    );
  }

  return (
    <Select
      aria-label="Agent"
      variant="ghost"
      className="agent-picker"
      options={options}
      value={value.id}
      disabled={disabled}
      onChange={(id) => {
        const next = agents.find((a) => a.id === id);
        if (next) onChange(next);
      }}
    />
  );
}
