import { useParams } from "react-router";

import { useAutomation } from "../../../api";
import { ComingSoon } from "../../../components/ComingSoon";

/** Routes `/automations/new` and `/automations/:automationId/edit`. */
export function AutomationEditor() {
  const { automationId = "" } = useParams();
  const automation = useAutomation(automationId);
  const editing = automationId !== "";
  return (
    <ComingSoon
      step="ui-automation-editor"
      title={editing ? `Edit ${automation.data?.name ?? "automation"}` : "New automation"}
      back={editing ? `/automations/${automationId}` : "/automations"}
      width="full"
    >
      Say what starts it and what happens next, one step after another.
    </ComingSoon>
  );
}
