import { AgentAvatar } from "@polvo/ui";
import { Link } from "react-router";

import { useAgents, useThreads } from "../../api";
import { agentSeed } from "../../lib/agents";
import { useActiveSpace } from "../../state/useActiveSpace";

import "./chat.css";

const STATE_WORDS = {
  working: "Working…",
  waiting_approval: "Needs your OK",
  error: "Couldn't finish",
  idle: null,
} as const;

/**
 * Route `/`. On a phone this route *is* the chat list (the shell shows the list and hides this).
 * On wider screens the list sits beside it and this is the quiet side: your team, standing by.
 */
export function Home() {
  const { space } = useActiveSpace();
  const threads = useThreads().data ?? [];
  const agents = useAgents().data ?? [];
  const team = threads.flatMap((t) => {
    const agent = agents.find((a) => a.id === t.agentId);
    return t.kind === "agent" && agent && agent.directChat ? [{ thread: t, agent }] : [];
  });

  return (
    <section className="home polvo-scroll">
      <div className="home__head">
        <h1 className="home__title">{space?.name ?? "polvo"}</h1>
        <p className="home__text">
          {team.length === 0 ? "Add an agent to get started." : "Who do you need?"}
        </p>
      </div>
      <ul className="home__team" role="list">
        {team.map(({ thread, agent }) => {
          const words = STATE_WORDS[thread.state];
          return (
            <li key={thread.id}>
              <Link className="home__agent" to={`/chat/${thread.id}`}>
                <AgentAvatar
                  seed={agentSeed(agent)}
                  size="xl"
                  animated
                  state={thread.state === "working" ? "working" : "idle"}
                />
                <span className="home__name">{agent.name}</span>
                {words ? (
                  <span className={`home__state home__state--${thread.state}`}>{words}</span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
