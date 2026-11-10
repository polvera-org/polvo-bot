import { AgentAvatar, Badge, Button, ListGroup, ListRow, PageHeader } from "@polvo/ui";
import { Bot, Plus } from "lucide-react";
import { useNavigate } from "react-router";

import { useAgents } from "../../api";
import { QueryView } from "../../components/QueryView";
import { agentSeed } from "../../lib/agents";
import { signals } from "../../lib/signals";

/** Route `/agents`: every agent in the space. */
export function AgentsPage() {
  const agents = useAgents();
  const navigate = useNavigate();
  return (
    <section className="page page--reading">
      <PageHeader
        title="Agents"
        description="Who does the work: a job, instructions, skills and a default harness."
        primaryAction={
          <Button
            variant="primary"
            leadingIcon={<Plus />}
            disabled
            title="Editing arrives in a later step"
          >
            New agent
          </Button>
        }
      />
      <QueryView
        query={agents}
        label="agents"
        empty={{
          icon: <Bot />,
          title: "No agents yet",
          description: "Agents you add show up here.",
        }}
      >
        {(list) => (
          <ListGroup title={`${list.length} agents`} sticky={false}>
            {list.map((a) => (
              <ListRow
                key={a.id}
                title={a.name}
                subtitle={a.job || "No job description"}
                leading={<AgentAvatar seed={agentSeed(a)} name={a.name} size="sm" />}
                signals={signals(
                  a.isBundled && <Badge key="b">Bundled</Badge>,
                  !a.directChat && <Badge key="d">Delegate only</Badge>,
                )}
                trailing={<span className="text-muted">{a.harness ?? "router"}</span>}
                onClick={() => void navigate(`/agents/${a.id}`)}
              />
            ))}
          </ListGroup>
        )}
      </QueryView>
    </section>
  );
}
