import { useParams } from "react-router";

import { ComingSoon } from "../../components/ComingSoon";

/** Route `/automations/:automationId/runs/:runId`: what one run did, step by step. */
export function AutomationRun() {
  const { automationId = "" } = useParams();
  return (
    <ComingSoon step="ui-automations" title="Run" back={`/automations/${automationId}`}>
      Each step of this run, what it produced, and where it stopped if it failed.
    </ComingSoon>
  );
}
