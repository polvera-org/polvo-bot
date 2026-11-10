import { Banner, Button, SkeletonList } from "@polvo/ui";
import { useParams } from "react-router";

import { useAgent } from "../../../api";
import { PageScaffold } from "../../../components/PageScaffold";
import { EditorForm } from "./EditorForm";

/** Routes `/agents/new` and `/agents/:agentId/edit`. */
export function AgentEditor() {
  const { agentId = "" } = useParams();
  return agentId === "" ? <EditorForm /> : <EditExisting agentId={agentId} />;
}

function EditExisting({ agentId }: { agentId: string }) {
  const agent = useAgent(agentId);
  if (agent.data) return <EditorForm key={agent.data.id} agent={agent.data} />;
  return (
    <PageScaffold title="Edit agent" back={`/agents/${agentId}`}>
      {agent.isError ? (
        <Banner
          tone="danger"
          title="Couldn't open this agent."
          action={
            <Button size="sm" onClick={() => void agent.refetch()}>
              Try again
            </Button>
          }
        >
          It may have been deleted. Your other agents are fine.
        </Banner>
      ) : (
        <SkeletonList rows={4} label="Loading the agent" />
      )}
    </PageScaffold>
  );
}
