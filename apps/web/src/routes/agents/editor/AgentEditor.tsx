import { useParams } from "react-router";

import { useAgent } from "../../../api";
import { ComingSoon } from "../../../components/ComingSoon";

/** Routes `/agents/new` and `/agents/:agentId/edit`. */
export function AgentEditor() {
  const { agentId = "" } = useParams();
  const agent = useAgent(agentId);
  const editing = agentId !== "";
  return (
    <ComingSoon
      step="ui-agent-editor"
      title={editing ? `Edit ${agent.data?.name ?? "agent"}` : "New agent"}
      back={editing ? `/agents/${agentId}` : "/agents"}
    >
      Name it, say what it is good at, and pick what it may use.
    </ComingSoon>
  );
}
