import { ChatTextIcon } from "@phosphor-icons/react/dist/csr/ChatText";
import { TargetIcon } from "@phosphor-icons/react/dist/csr/Target";
import type { AutomationDto } from "@polvo/shared";
import { Banner, Button, Icon, NavRow, RowGroup, SkeletonList } from "@polvo/ui";
import type { UseQueryResult } from "@tanstack/react-query";
import { useNavigate } from "react-router";

import type { WorkLoopGoals as Goals } from "../../api";
import { useMessageAgent } from "../../lib/messageAgent";
import { writeDraft } from "../chat/drafts";
import { asksMainAgent, useAutomationContext } from "./parts";

/** What the button leaves in the chat's composer. Never sent: the owner presses send. */
export const FIRST_GOALS_DRAFT = "Let's set the work loop's first goals.";
export const REPLAN_DRAFT = "Let's re-plan the work loop's goals.";

type Graph = Pick<AutomationDto, "nodes">;

/** The routine reads `work_status`: the Work loop or the Morning brief, or a copy of either. */
export const readsWorkStatus = (a: Graph): boolean =>
  a.nodes.some((n) => n.type === "core.call_tool" && n.config.tool === "work_status");

/** Its `work_status` step has the input `flag` on. */
const statusFlag = (a: Graph, flag: "requireGoals" | "requireLead"): boolean =>
  a.nodes.some(
    (n) =>
      n.type === "core.call_tool" &&
      n.config.tool === "work_status" &&
      typeof n.config.input === "object" &&
      n.config.input !== null &&
      (n.config.input as Record<string, unknown>)[flag] === true,
  );

/** It starts nothing without goals: its `work_status` step has `requireGoals` on (the Work loop). */
export const needsGoals = (a: Graph): boolean => statusFlag(a, "requireGoals");

/**
 * It wakes no one while its agent can't lead: its `work_status` step has `requireLead` on (the Work
 * loop from v4). An older copy wakes the agent anyway, and the agent can only say it can't lead.
 */
export const needsLead = (a: Graph): boolean => statusFlag(a, "requireLead");

/** The Work loop, of any version: it branches on `work_status` to start work. Not the brief. */
export const startsWork = (a: Graph): boolean =>
  readsWorkStatus(a) && a.nodes.some((n) => n.type === "core.branch");

/**
 * A Work loop from before goals (v2, or a copy of it): it branches on `work_status` to start work,
 * but does not wait for goals. The Morning brief has no branch: it starts nothing either way.
 */
export const startsWithoutGoals = (a: Graph): boolean =>
  readsWorkStatus(a) && !needsGoals(a) && a.nodes.some((n) => n.type === "core.branch");

/** The agent the routine asks: its `core.prompt_agent` step's. */
export const askedAgentId = (a: Graph): string | null => {
  const id = a.nodes.find((n) => n.type === "core.prompt_agent")?.config.agentId;
  return typeof id === "string" && id !== "" ? id : null;
};

/** Where the agent's Can lead switch is: its settings, opened on Advanced. */
export const leadSettingsPath = (agentId: string): string => `/agents/${agentId}/edit?focus=advanced`;

/** The routine's editor, opened on step `stepId`'s settings. */
export const editStepPath = (automationId: string, stepId: string): string =>
  `/automations/${automationId}/edit?step=${encodeURIComponent(stepId)}`;

/**
 * Why the Work loop's agent won't lead, as the engine's `readWorkLead` reads it. `cannot_lead`: the
 * agent is here with Can lead off. `missing`: its ask step names no live agent (deleted, unknown,
 * or a key such as `core/lead` that was never swapped for an id); `stepId` is that step. `no_main`:
 * its ask step asks the main agent by reference, and the space has none.
 */
export type LeadGap =
  | { state: "cannot_lead"; agentId: string; name: string }
  | { state: "missing"; stepId: string }
  | { state: "no_main" };

/** Where the main agent is chosen: an agent's editor, from the agents list. */
export const AGENTS_PATH = "/agents";

/**
 * The Work loop's lead gap, else null. Without Can lead the agent has no `work_status`, children or
 * spawn tools, and without the agent there is no one to wake: either way the loop starts nothing.
 * Nothing is said while the agents list is still loading, when every agent would look missing.
 */
export function useLeadGap(a: Graph): LeadGap | null {
  const cx = useAutomationContext();
  if (!startsWork(a) || !cx.agentsLoaded) return null;
  const ask = a.nodes.find((n) => n.type === "core.prompt_agent");
  if (!ask) return null;
  const agent = cx.agentOf(ask);
  if (!agent)
    return asksMainAgent(ask) ? { state: "no_main" } : { state: "missing", stepId: ask.id };
  // Absent reads as off, as the agent's own settings show it.
  return agent.canLead !== true ? { state: "cannot_lead", agentId: agent.id, name: agent.name } : null;
}

/**
 * Shown before the goals: the Work loop's agent can't lead, or is gone, so the loop starts nothing
 * whatever the goals say. The button opens where it is fixed: that agent's settings, where the Can
 * lead switch is, or the routine's editor on the step that asks the agent.
 */
export function WorkLoopLead({ a }: { a: AutomationDto }) {
  const gap = useLeadGap(a);
  const navigate = useNavigate();
  if (!gap) return null;
  if (gap.state === "no_main")
    return (
      <Banner
        tone="warning"
        title="This space has no main agent"
        action={
          <Button size="sm" onClick={() => void navigate(AGENTS_PATH)}>
            Open agents
          </Button>
        }
      >
        So the work loop starts nothing. Open an agent and choose Make main agent.
      </Banner>
    );
  if (gap.state === "missing")
    return (
      <Banner
        tone="warning"
        title="The agent this routine asks is gone"
        action={
          <Button size="sm" onClick={() => void navigate(editStepPath(a.id, gap.stepId))}>
            Choose an agent
          </Button>
        }
      >
        So the work loop starts nothing. Choose another agent in the step that asks it.
      </Banner>
    );
  return (
    <Banner
      tone="warning"
      title={`${gap.name} can't lead yet`}
      action={
        <Button size="sm" onClick={() => void navigate(leadSettingsPath(gap.agentId))}>
          Open {gap.name}&apos;s settings
        </Button>
      }
    >
      So the work loop starts nothing. Switch on Can lead in its settings, under Advanced.
    </Banner>
  );
}

/**
 * Opens the owner's chat with the routine's agent and leaves the goals draft in its composer. The
 * agent's name, for the button's words ("your main agent" until it is known).
 */
export function useGoalsChat(a: Graph) {
  const cx = useAutomationContext();
  const chat = useMessageAgent();
  const ask = a.nodes.find((n) => n.type === "core.prompt_agent");
  // A step that asks the main agent opens the chat with whoever it is now.
  const agentId = ask && asksMainAgent(ask) ? (cx.mainAgent?.id ?? null) : askedAgentId(a);
  const name = (ask ? cx.agentOf(ask)?.name : undefined) ?? "your main agent";
  const open = (draft: string) => {
    if (agentId) chat.message(agentId, { before: (id) => writeDraft(id, draft) });
  };
  return { name, open, available: agentId !== null, pending: chat.pending };
}

/**
 * The Work loop's goals on its page (work loop first run design 2.5), read-only: they change only
 * in the owner's chat with the main agent. Set: the goals as a numbered list and "Re-plan with
 * <Name>". Otherwise a banner that says the loop starts nothing until the first goals are agreed,
 * with "Set goals with <Name>". Both buttons open that chat with a draft; neither sends it.
 */
export function WorkLoopGoals({ a, goals }: { a: AutomationDto; goals: UseQueryResult<Goals> }) {
  const chat = useGoalsChat(a);

  if (goals.isPending) return <SkeletonList rows={2} label="Loading your goals" />;
  if (goals.isError)
    return (
      <Banner
        tone="danger"
        title="Couldn't load your goals."
        action={
          <Button size="sm" onClick={() => void goals.refetch()}>
            Try again
          </Button>
        }
      />
    );

  const g = goals.data;
  if (g.state === "set")
    return (
      <RowGroup
        title="Goals"
        aside={g.goals.length}
        note={`Goals change only in your chat with ${chat.name}.`}
        className="auto-goals"
      >
        <ol className="auto-goals__list">
          {g.goals.map((goal, i) => (
            <li key={i} className="auto-goals__goal">
              {goal}
            </li>
          ))}
        </ol>
        {chat.available ? (
          <NavRow
            icon={<Icon icon={ChatTextIcon} />}
            label={`Re-plan with ${chat.name}`}
            description="Opens your chat with a draft. Nothing is sent until you send it."
            onClick={() => chat.open(REPLAN_DRAFT)}
            disabled={chat.pending}
          />
        ) : null}
      </RowGroup>
    );

  return (
    <Banner
      tone="info"
      icon={<Icon icon={TargetIcon} />}
      title={g.state === "unreadable" ? "Couldn't read your goals" : "No goals yet"}
      action={
        chat.available ? (
          <Button size="sm" loading={chat.pending} onClick={() => chat.open(FIRST_GOALS_DRAFT)}>
            Set goals with {chat.name}
          </Button>
        ) : null
      }
    >
      {startsWithoutGoals(a)
        ? `This copy starts work without goals. Update it from the Market and it waits until you and ${chat.name} agree on your first goals.`
        : `The work loop starts nothing until you and ${chat.name} agree on your first goals. Until then it checks quietly and says nothing.`}
    </Banner>
  );
}
