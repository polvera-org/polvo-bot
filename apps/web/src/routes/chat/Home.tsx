import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { AgentAvatar, Button, Icon, StatusPill, type StatusTone } from "@polvo/ui";
import { Link, useNavigate } from "react-router";

import { useAgents, useThreads, type Thread } from "../../api";
import { useAgentStatus } from "../../api/agentProfile";
import { useNavPrefs } from "../../api/navPrefs";
import { orderRows } from "../../layout/roster-order";
import { faceOfThread } from "../../layout/status";
import { agentSeed } from "../../lib/agents";
import { useMessageAgent } from "../../lib/messageAgent";
import { APP_NAME, useTabTitle } from "../../lib/title";
import { useActiveSpace } from "../../state/useActiveSpace";

import "./chat.css";

/** What an agent's chat is up to, in words, with the colour that has that job. */
const STATE_WORDS: Record<Thread["state"], { words: string; tone: StatusTone } | null> = {
  waiting_approval: { words: "Needs your OK", tone: "needs" },
  error: { words: "Couldn't finish", tone: "failed" },
  working: { words: "Working", tone: "working" },
  compacting: { words: "Compacting", tone: "working" },
  idle: null,
};

/** Whoever needs you comes first, then whoever is busy, then the rest as the list has them. */
const ORDER: Record<Thread["state"], number> = {
  waiting_approval: 0,
  error: 1,
  working: 2,
  compacting: 2,
  idle: 3,
};

/**
 * One face per agent, however many chats it has: the chat that most needs a look (the order of
 * `ORDER`), and its main chat when they are level. Sorted the same way.
 */
export function teamOf<T extends Pick<Thread, "kind" | "agentId" | "state" | "isDefault">, A extends { id: string; directChat?: boolean }>(
  threads: T[],
  agents: A[],
): { thread: T; agent: A }[] {
  const byAgent = new Map<string, { thread: T; agent: A }>();
  for (const t of threads) {
    const agent = agents.find((a) => a.id === t.agentId);
    if (t.kind !== "agent" || !agent || !agent.directChat) continue;
    const had = byAgent.get(agent.id);
    const rank = (x: T) => ORDER[x.state] * 2 + (x.isDefault === false ? 1 : 0);
    if (!had || rank(t) < rank(had.thread)) byAgent.set(agent.id, { thread: t, agent });
  }
  return [...byAgent.values()].sort((a, b) => ORDER[a.thread.state] - ORDER[b.thread.state]);
}

export type HomeEntry<T, A> = { agent: A; thread?: T };

/**
 * Faces in the owner's sidebar order (the same `orderRows` rule the sidebar uses). With nothing
 * stored: today's order, those who need you first, then agents with no chat yet.
 */
export function homeEntries<T, A extends { id: string }>(
  team: { thread: T; agent: A }[],
  newcomers: A[],
  stored: readonly string[],
): HomeEntry<T, A>[] {
  return orderRows<HomeEntry<T, A>>(
    [...team, ...newcomers.map((agent) => ({ agent }))],
    (e) => e.agent.id,
    stored,
  );
}

/**
 * Route `/`. On a phone this route *is* the chat list (the shell shows the list and hides this).
 * On wider screens the list sits beside it and this is the quiet side: your team, standing by,
 * each one a tap away. Not a dashboard: no numbers, no feed. Each face says how its agent is
 * doing (the same mapping as the chat list), and lime shows only when someone waits on you.
 */
export function Home() {
  const { space } = useActiveSpace();
  const navigate = useNavigate();
  const threads = useThreads();
  const agents = useAgents().data ?? [];
  const statuses = useAgentStatus().data ?? [];
  const paused = new Set(statuses.filter((s) => s.paused).map((s) => s.agentId));
  useTabTitle("Workspace");
  const team = teamOf(threads.data ?? [], agents);
  // Agents with no chat yet (chats are made on first use): a tap makes it and opens it.
  const loaded = threads.isSuccess;
  const newcomers = loaded
    ? agents.filter((a) => a.directChat && !team.some((m) => m.agent.id === a.id))
    : [];
  const { agentOrder } = useNavPrefs();
  const entries = homeEntries(team, newcomers, agentOrder);
  const chat = useMessageAgent();
  const waiting = team.filter((m) => m.thread.state === "waiting_approval").length;

  return (
    <section className="home polvo-scroll" aria-label="Your team">
      <div className="home__head">
        <h1 className="home__title">{space?.name ?? APP_NAME}</h1>
        <p className="home__text">
          {!loaded ? (
            " "
          ) : team.length + newcomers.length === 0 ? (
            "Nobody here yet. Add your first agent and say hello."
          ) : waiting > 0 ? (
            <StatusPill tone="needs">
              {waiting === 1
                ? "One of them is waiting for you."
                : `${waiting} of them are waiting for you.`}
            </StatusPill>
          ) : (
            "Who do you need?"
          )}
        </p>
      </div>
      {loaded && team.length + newcomers.length === 0 ? (
        // Adding an agent starts something; it is not a yes to a question, so it is sky.
        <Button
          variant="sky"
          leadingIcon={<Icon icon={PlusIcon} />}
          onClick={() => void navigate("/agents/new")}
        >
          Add an agent
        </Button>
      ) : (
        <ul className="home__team" role="list">
          {entries.map(({ thread, agent }) => {
            if (!thread) {
              return (
                <li key={agent.id}>
                  <Link
                    className="home__agent"
                    to={`/agents/${agent.id}`}
                    onClick={chat.onLinkClick(agent.id)}
                  >
                    <AgentAvatar
                      seed={agentSeed(agent)}
                      size="xl"
                      state={paused.has(agent.id) ? "sleeping" : "idle"}
                    />
                    <span className="home__name">{agent.name}</span>
                    <span className="home__job">{paused.has(agent.id) ? "Paused" : agent.job}</span>
                  </Link>
                </li>
              );
            }
            const state = STATE_WORDS[thread.state];
            const isPaused = paused.has(agent.id);
            return (
              <li key={thread.id}>
                <Link className="home__agent" to={`/chat/${thread.id}`}>
                  <AgentAvatar
                    seed={agentSeed(agent)}
                    size="xl"
                    animated={thread.state === "working" || thread.state === "compacting"}
                    state={faceOfThread(thread, isPaused)}
                  />
                  <span className="home__name">{agent.name}</span>
                  {state ? (
                    <StatusPill tone={state.tone}>{state.words}</StatusPill>
                  ) : isPaused ? (
                    <span className="home__job">Paused</span>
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
