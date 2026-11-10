import type { ThreadState } from "@polvo/shared";
import { AgentAvatar, Button, RowGroup } from "@polvo/ui";
import { Bot, Store } from "lucide-react";
import { Link, useNavigate } from "react-router";

import { useAgents, useThreads, type Agent } from "../../api";
import { useAgentStatus, type AgentStatus } from "../../api/agentProfile";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { agentSeed } from "../../lib/agents";
import { presenceOf } from "./profileText";
import "./agents.css";

/** Route `/agents`: everyone who works for the owner in this space, as people. */
export function AgentsPage() {
  const agents = useAgents();
  const statuses = useAgentStatus().data;
  const threads = useThreads().data;
  const navigate = useNavigate();

  return (
    <PageScaffold
      title="Agents"
      back="/settings"
      description="Everyone who works for you in this space. Open one to see what it can do."
      primaryAction={{ label: "New agent", to: "/agents/new" }}
    >
      <QueryView
        query={agents}
        label="agents"
        empty={{
          icon: <Bot />,
          title: "No agents yet",
          description: "An agent is someone you can give work to and chat with. Start with a name and one sentence about its job.",
          action: (
            <>
              <Button variant="primary" onClick={() => void navigate("/agents/new")}>
                New agent
              </Button>{" "}
              <Button onClick={() => void navigate("/market")}>Add a ready-made agent</Button>
            </>
          ),
        }}
      >
        {(list) => {
          const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
          const mine = sorted.filter((a) => a.directChat);
          const helpers = sorted.filter((a) => !a.directChat);
          const tile = (a: Agent) => (
            <li key={a.id}>
              <Tile
                agent={a}
                status={statuses?.find((s) => s.agentId === a.id)}
                state={threads?.find((t) => t.kind === "agent" && t.agentId === a.id)?.state}
              />
            </li>
          );
          return (
            <div className="agents-page">
              {mine.length > 0 ? (
                <section className="agents-group" aria-labelledby="agents-mine">
                  <h2 className="agents-group__title" id="agents-mine">
                    Your agents
                  </h2>
                  <ul className="agents-grid">{mine.map(tile)}</ul>
                </section>
              ) : null}
              {helpers.length > 0 ? (
                <section className="agents-group" aria-labelledby="agents-helpers">
                  <h2 className="agents-group__title" id="agents-helpers">
                    Helpers
                  </h2>
                  <p className="agents-group__note">
                    Only other agents ask these. You will not find them in your chats.
                  </p>
                  <ul className="agents-grid">{helpers.map(tile)}</ul>
                </section>
              ) : null}
              <RowGroup>
                <LinkRow
                  to="/market"
                  icon={<Store />}
                  label="Add a ready-made agent"
                  description="Browse agents others made, and add one in a tap"
                />
              </RowGroup>
            </div>
          );
        }}
      </QueryView>
    </PageScaffold>
  );
}

function Tile({
  agent,
  status,
  state,
}: {
  agent: Agent;
  status: AgentStatus | undefined;
  state: ThreadState | undefined;
}) {
  const presence = presenceOf(state ? { state } : undefined, status?.readiness);
  const word = presence.line === "Ready" ? null : presence.line;
  return (
    <Link to={`/agents/${agent.id}`} className="agent-tile">
      <AgentAvatar seed={agentSeed(agent)} size={72} state={presence.avatar} />
      <span className="agent-tile__name">{agent.name}</span>
      <span className="agent-tile__job">{agent.job || "No job written yet"}</span>
      {word ? (
        <span className={`agent-tile__state agent-tile__state--${presence.avatar}`}>{word}</span>
      ) : null}
    </Link>
  );
}
