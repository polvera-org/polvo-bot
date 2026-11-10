import { AgentAvatar, type AgentAvatarProps } from "@polvo/ui";

import { agentSeed, useLeadAgent } from "../lib/agents";

/**
 * The space's main agent, drawn from the seed the owner chose at setup, the same way the roster
 * and its chat draw it. Polvo's own look only while loading or when the space has no main agent.
 */
export function LeadAvatar(props: Omit<AgentAvatarProps, "seed" | "look">) {
  const lead = useLeadAgent();
  return lead ? <AgentAvatar {...props} seed={agentSeed(lead)} /> : <AgentAvatar {...props} seed="" look="polvo" />;
}
