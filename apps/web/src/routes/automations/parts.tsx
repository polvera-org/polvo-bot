// Small pieces the automation screens and the editor share: the mark that says how a run went,
// the node of a step on a flow (an agent's face, or an icon in a ring), and the agents a screen
// needs to name. Nothing here fetches except `useAutomationContext`.
import { ArrowsSplitIcon } from "@phosphor-icons/react/dist/csr/ArrowsSplit";
import { ChatTextIcon } from "@phosphor-icons/react/dist/csr/ChatText";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { CircleNotchIcon } from "@phosphor-icons/react/dist/csr/CircleNotch";
import { ClockIcon } from "@phosphor-icons/react/dist/csr/Clock";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { HashIcon } from "@phosphor-icons/react/dist/csr/Hash";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { MinusIcon } from "@phosphor-icons/react/dist/csr/Minus";
import { PauseIcon } from "@phosphor-icons/react/dist/csr/Pause";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { QuestionIcon } from "@phosphor-icons/react/dist/csr/Question";
import { WrenchIcon } from "@phosphor-icons/react/dist/csr/Wrench";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { MAIN_AGENT_REF, type AutomationNode, type NodeRunDto } from "@polvo/shared";
import { AgentAvatar, Icon, type IconGlyph } from "@polvo/ui";
import { useMemo } from "react";

import { useAgents, useEditorCatalog, useSpaceSettings } from "../../api";
import { agentSeed } from "../../lib/agents";
import { stepLook, type AgentName, type StepLook } from "./editor/model/words";
import { asksOwner, isChoice, type RunLook } from "./words";

import "./automations.css";

const MARKS: Record<RunLook["kind"], IconGlyph> = {
  done: CheckIcon,
  failed: XIcon,
  waiting: HandPalmIcon,
  going: CircleNotchIcon,
  stopped: PauseIcon,
  missed: ClockIcon,
  declined: MinusIcon,
};

/**
 * How a run went, as a mark printed on the page: no tile. `md` is an icon on a row; `lg` is a
 * ring, for a run that has no agent to show. The words always sit beside it.
 */
export function RunMark({ look, size = "md" }: { look: RunLook; size?: "md" | "lg" }) {
  return (
    <span className={`auto-mark auto-mark--${size}`} data-kind={look.kind} aria-hidden>
      <Icon icon={MARKS[look.kind]} size={size === "lg" ? 30 : look.kind === "waiting" ? 14 : 20} />
    </span>
  );
}

export const STEP_ICONS: Record<Exclude<StepLook, "agent">, IconGlyph> = {
  clock: ClockIcon,
  "hand-start": PlayIcon,
  ok: HandPalmIcon,
  message: ChatTextIcon,
  branch: ArrowsSplitIcon,
  tool: WrenchIcon,
  publish: GlobeIcon,
  slack: HashIcon,
  research: MagnifyingGlassIcon,
  unknown: QuestionIcon,
};

/**
 * What a step is doing, in the kit's words for an agent. `off` is a step that has not run (or
 * was left out): it is drawn at rest and quieter.
 */
export type GlyphState = "idle" | "working" | "needs-you" | "done" | "failed" | "off";

/** What a step's node shows during and after a run. */
export function glyphStateOf(step: NodeRunDto): GlyphState {
  if (asksOwner(step)) return "needs-you";
  switch (step.status) {
    case "running":
    case "waiting":
      return "working";
    case "succeeded":
      return "done";
    case "failed":
      // a no, or a stop, is the owner's choice: nothing broke
      return isChoice(step) ? "off" : "failed";
    default:
      return "off";
  }
}

/**
 * The node of a step on a flow. An agent step is the agent itself, with the state on its face;
 * any other step is an icon in a ring that fills in the colour of its state. No tile behind it.
 */
export function StepGlyph({
  agent,
  state = "idle",
  look,
}: {
  agent?: { name: string; avatarSeed: string | null } | undefined;
  state?: GlyphState;
  look: StepLook;
}) {
  if (look === "agent")
    return (
      <span className="auto-glyph auto-glyph--agent" data-state={state} aria-hidden>
        <AgentAvatar
          seed={agentSeed(agent ?? { name: "agent", avatarSeed: null })}
          size={44}
          state={state === "off" ? "idle" : state}
          /* the one step that is working is the only thing on the flow that moves */
          animated={state === "working"}
        />
      </span>
    );
  return (
    <span className="auto-glyph" data-look={look} data-state={state} aria-hidden>
      <Icon icon={STEP_ICONS[look]} size={20} />
    </span>
  );
}

/** The step asks the space's main agent by reference (`MAIN_AGENT_REF`), not one agent by id. */
export const asksMainAgent = (node: Pick<AutomationNode, "config">): boolean =>
  node.config.agentId === MAIN_AGENT_REF;

/**
 * The names the wording helpers read a step's agent by: each agent's, and the main agent's under
 * the reference, so a step that asks it reads "Ask Ori" and "Ori's answer".
 */
export function agentNamesOf(
  agents: readonly { id: string; name: string }[],
  mainAgentId: string | null,
): AgentName[] {
  const names: AgentName[] = agents.map((a) => ({ id: a.id, name: a.name }));
  const main = mainAgentId ? agents.find((a) => a.id === mainAgentId) : undefined;
  if (main) names.push({ id: MAIN_AGENT_REF, name: main.name });
  return names;
}

/**
 * Agents by id, the catalog, and the names the editor's wording helpers want. A step that asks the
 * main agent by reference reads as the space's main agent now (`mainAgentId`), everywhere.
 */
export function useAutomationContext() {
  const agents = useAgents();
  const catalog = useEditorCatalog();
  const settings = useSpaceSettings();
  const mainAgentId = settings.data?.mainAgentId ?? null;
  return useMemo(() => {
    const list = agents.data ?? [];
    const byId = new Map(list.map((a) => [a.id, a]));
    const main = mainAgentId ? byId.get(mainAgentId) : undefined;
    const names = agentNamesOf(list, mainAgentId);
    return {
      ready: Boolean(catalog.data && agents.data),
      /**
       * The agents list and the space's main agent have come: an id missing from the list is no
       * live agent, and a step that asks the main agent finds none, not one still on its way.
       */
      agentsLoaded: agents.data !== undefined && settings.data !== undefined,
      catalog: catalog.data,
      agents: list,
      names,
      /** The space's main agent, when it has one. */
      mainAgent: main,
      agentOf: (node: Pick<AutomationNode, "config">) =>
        asksMainAgent(node)
          ? main
          : typeof node.config.agentId === "string"
            ? byId.get(node.config.agentId)
            : undefined,
      stepLookOf: (node: Pick<AutomationNode, "type" | "config">): StepLook =>
        catalog.data ? stepLook(node, catalog.data) : "unknown",
    };
  }, [agents.data, catalog.data, settings.data, mainAgentId]);
}
