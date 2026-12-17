import { AgentAvatar } from "@polvo/ui";
import { useId } from "react";

import { useAgents, useThreads } from "../../api";
import { useAgentStatus } from "../../api/agentProfile";
import { useNavPrefs } from "../../api/navPrefs";
import { agentSeed } from "../../lib/agents";
import { useMessageAgent } from "../../lib/messageAgent";
import { useTabTitle } from "../../lib/title";
import { homeEntries, teamOf } from "../../routes/chat/Home";
import { faceOfThread } from "../status";
import { usePaneActive } from "./paneContext";
import { useStage } from "./useStage";
import { emptyPaneWords } from "./words";

import "../../routes/chat/chat.css";

/**
 * An empty pane (the mockup's "Who do you need?"): the team as on Home, in the sidebar's order,
 * smaller. A face opens that agent's main chat in this pane (moved here when it is open
 * elsewhere, made when it has none yet). The active one names the browser tab "New pane".
 */
export function EmptyPane({ leafId }: { leafId: string }) {
  const titleId = useId();
  const { open } = useStage();
  const agents = useAgents().data ?? [];
  const threads = useThreads();
  const paused = new Set(
    (useAgentStatus().data ?? []).filter((s) => s.paused).map((s) => s.agentId),
  );
  const team = teamOf(threads.data ?? [], agents);
  const newcomers = threads.isSuccess
    ? agents.filter((a) => a.directChat && !team.some((m) => m.agent.id === a.id))
    : [];
  const entries = homeEntries(team, newcomers, useNavPrefs().agentOrder);
  const { message } = useMessageAgent();
  useTabTitle(usePaneActive() ? emptyPaneWords.label : undefined);
  return (
    <section className="home pane-empty polvo-scroll" aria-labelledby={titleId}>
      <div className="home__head">
        <h2 id={titleId} className="home__title pane-empty__title">
          Who do you need?
        </h2>
      </div>
      <ul className="home__team" role="list">
        {entries.map(({ agent, thread }) => (
          <li key={agent.id}>
            <button
              type="button"
              className="home__agent pane-empty__agent"
              onClick={() =>
                message(agent.id, { replace: true, before: (id) => open(id, "here", leafId) })
              }
            >
              <AgentAvatar
                seed={agentSeed(agent)}
                size="lg"
                state={thread ? faceOfThread(thread, paused.has(agent.id)) : "idle"}
              />
              <span className="home__name">{agent.name}</span>
              <span className="home__job">{paused.has(agent.id) ? "Paused" : agent.job}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
