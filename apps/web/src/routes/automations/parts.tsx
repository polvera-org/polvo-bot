// Small pieces the three automation screens share: the mark that says how something went, the
// icon of a step, and the agents a screen needs to name. Nothing here fetches except `useAgentMap`.
import type { AutomationNode } from "@polvo/shared";
import { AgentAvatar } from "@polvo/ui";
import {
  Check,
  CircleHelp,
  Clock,
  Globe,
  Hand,
  Hash,
  Loader,
  MessageSquare,
  Minus,
  Pause,
  Play,
  Search,
  Split,
  Wrench,
  X,
} from "lucide-react";
import { useMemo, type ReactNode } from "react";

import { useAgents, useEditorCatalog } from "../../api";
import { agentSeed } from "../../lib/agents";
import { stepLook, type AgentName, type StepLook } from "./editor/model/words";
import type { RunLook, Tone } from "./words";

import "./automations.css";

const MARKS: Record<RunLook["kind"], ReactNode> = {
  done: <Check />,
  failed: <X />,
  waiting: <Hand />,
  going: <Loader />,
  stopped: <Pause />,
  missed: <Clock />,
  declined: <Minus />,
};

/** A round mark that says how a run went. Colour never carries it alone: the words sit beside it. */
export function RunMark({ look, size = "md" }: { look: RunLook; size?: "md" | "lg" }) {
  return (
    <span
      className={`auto-mark auto-mark--${size}`}
      data-tone={look.tone}
      data-kind={look.kind}
      aria-hidden
    >
      {MARKS[look.kind]}
    </span>
  );
}

/** A mark for a state that has no run behind it (a switch that is off, a plugin that is missing). */
export function ToneMark({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="auto-mark auto-mark--md" data-tone={tone} aria-hidden>
      {children}
    </span>
  );
}

const STEP_ICONS: Record<Exclude<StepLook, "agent">, ReactNode> = {
  clock: <Clock />,
  "hand-start": <Play />,
  ok: <Hand />,
  message: <MessageSquare />,
  branch: <Split />,
  tool: <Wrench />,
  publish: <Globe />,
  slack: <Hash />,
  research: <Search />,
  unknown: <CircleHelp />,
};

/** The icon tile of a step. An agent step shows the agent, in the state it is in. */
export function StepGlyph({
  agent,
  state = "idle",
  look,
}: {
  agent?: { name: string; avatarSeed: string | null } | undefined;
  state?: "idle" | "working" | "waiting" | "error";
  look: StepLook;
}) {
  if (look === "agent")
    return (
      <span className="auto-glyph auto-glyph--agent" aria-hidden>
        <AgentAvatar
          seed={agentSeed(agent ?? { name: "agent", avatarSeed: null })}
          size="md"
          state={state}
        />
      </span>
    );
  return (
    <span className="auto-glyph" data-look={look} aria-hidden>
      {STEP_ICONS[look]}
    </span>
  );
}

/** Agents by id, the catalog, and the names the editor's wording helpers want. */
export function useAutomationContext() {
  const agents = useAgents();
  const catalog = useEditorCatalog();
  return useMemo(() => {
    const list = agents.data ?? [];
    const byId = new Map(list.map((a) => [a.id, a]));
    const names: AgentName[] = list.map((a) => ({ id: a.id, name: a.name }));
    return {
      ready: Boolean(catalog.data && agents.data),
      catalog: catalog.data,
      agents: list,
      names,
      agentOf: (node: Pick<AutomationNode, "config">) =>
        typeof node.config.agentId === "string" ? byId.get(node.config.agentId) : undefined,
      stepLookOf: (node: Pick<AutomationNode, "type" | "config">): StepLook =>
        catalog.data ? stepLook(node, catalog.data) : "unknown",
    };
  }, [agents.data, catalog.data]);
}
