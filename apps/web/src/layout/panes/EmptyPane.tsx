import { AgentAvatar, Button } from "@polvo/ui";
import { useId, useState } from "react";

import { useAgents, useThreads } from "../../api";
import { useAgentStatus } from "../../api/agentProfile";
import { useNavPrefs } from "../../api/navPrefs";
import { agentSeed } from "../../lib/agents";
import { useTabTitle } from "../../lib/title";
import { homeEntries, teamOf } from "../../routes/chat/Home";
import { useFilesPanel } from "../filesPanel";
import { faceOfThread } from "../status";
import { ChatPicker } from "./ChatPicker";
import { usePane, usePaneActive } from "./paneContext";
import { useStage } from "./useStage";
import { emptyPaneWords } from "./words";

import "../../routes/chat/chat.css";

/**
 * An empty pane (the mockup's "Who do you need?"): the team as on Home, in the sidebar's order,
 * smaller. A face opens that agent's chat picker in this pane (#799): its chats not open in this
 * group, or a new one. Choosing a face creates nothing. The active one names the browser tab
 * "New pane". "Or browse your files" makes this pane the active one and opens the Files panel
 * (the right sidebar, or the drawer on a phone and tablet): a file picked there fills it.
 */
export function EmptyPane({ leafId }: { leafId: string }) {
  const titleId = useId();
  const files = useFilesPanel();
  const tabId = usePane()?.tabId ?? null;
  const { focusPane } = useStage();
  const [picked, setPicked] = useState<string | null>(null);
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
  useTabTitle(usePaneActive() ? emptyPaneWords.label : undefined);
  const agent = picked === null ? null : agents.find((a) => a.id === picked);
  if (agent) return <ChatPicker agent={agent} leafId={leafId} onBack={() => setPicked(null)} />;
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
              onClick={() => setPicked(agent.id)}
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
      {files === null || tabId === null ? null : (
        <Button
          variant="ghost"
          className="pane-empty__files"
          onClick={() => {
            focusPane(leafId);
            files.open();
          }}
        >
          Or browse your files
        </Button>
      )}
    </section>
  );
}
