import { AgentAvatar, Button, type AgentAvatarState } from "@polvo/ui";
import { Plus } from "lucide-react";
import { Link, useNavigate } from "react-router";

import { useAgents, useThreads, type Thread } from "../../api";
import { agentSeed } from "../../lib/agents";
import { useActiveSpace } from "../../state/useActiveSpace";

import "./chat.css";

const STATE_WORDS: Record<Thread["state"], string | null> = {
  waiting_approval: "Needs your OK",
  error: "Couldn't finish",
  working: "Working…",
  idle: null,
};

const AVATAR_STATE: Record<Thread["state"], AgentAvatarState> = {
  idle: "idle",
  working: "working",
  waiting_approval: "waiting",
  error: "error",
};

/** Whoever needs you comes first, then whoever is busy, then the rest as the list has them. */
const ORDER: Record<Thread["state"], number> = { waiting_approval: 0, error: 1, working: 2, idle: 3 };

/**
 * Route `/`. On a phone this route *is* the chat list (the shell shows the list and hides this).
 * On wider screens the list sits beside it and this is the quiet side: your team, standing by,
 * each one a tap away. Not a dashboard: no numbers, no feed.
 */
export function Home() {
  const { space } = useActiveSpace();
  const navigate = useNavigate();
  const threads = useThreads();
  const agents = useAgents().data ?? [];
  const team = (threads.data ?? [])
    .flatMap((t) => {
      const agent = agents.find((a) => a.id === t.agentId);
      return t.kind === "agent" && agent && agent.directChat ? [{ thread: t, agent }] : [];
    })
    .sort((a, b) => ORDER[a.thread.state] - ORDER[b.thread.state]);
  const waiting = team.filter((m) => m.thread.state === "waiting_approval").length;
  const loaded = threads.isSuccess;

  return (
    <section className="home polvo-scroll" aria-label="Your team">
      <div className="home__head">
        <h1 className="home__title">{space?.name ?? "polvo"}</h1>
        <p className="home__text">
          {!loaded
            ? " "
            : team.length === 0
              ? "Nobody here yet. Add your first agent and say hello."
              : waiting > 0
                ? waiting === 1
                  ? "One of them is waiting for you."
                  : `${waiting} of them are waiting for you.`
                : "Who do you need?"}
        </p>
      </div>
      {loaded && team.length === 0 ? (
        <Button variant="primary" leadingIcon={<Plus />} onClick={() => void navigate("/agents/new")}>
          Add an agent
        </Button>
      ) : (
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
                    state={AVATAR_STATE[thread.state]}
                  />
                  <span className="home__name">{agent.name}</span>
                  {words ? (
                    <span className={`home__state home__state--${thread.state}`}>{words}</span>
                  ) : (
                    <span className="home__job">{agent.job}</span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
