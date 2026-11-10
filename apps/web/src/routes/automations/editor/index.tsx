import { SkeletonList } from "@polvo/ui";
import { lazy, Suspense } from "react";
import { useParams, type RouteObject } from "react-router";

import { PageScaffold } from "../../../components/PageScaffold";
import type { RouteHandle } from "../../../layout/Shell";

// A canvas wants the whole width on a tablet (see `RouteHandle`).
const handle: RouteHandle = { focus: true };

/**
 * The canvas is the heaviest screen in the app and most visits never open it, so it arrives on
 * its own, the first time someone builds or edits an automation. Until it does, the same bar and
 * the same quiet rows as its own loading state, so nothing jumps when it lands.
 */
const AutomationEditor = lazy(() =>
  import("./AutomationEditor").then((m) => ({ default: m.AutomationEditor })),
);

function AutomationEditorRoute() {
  const { automationId = "" } = useParams();
  const editing = automationId !== "";
  return (
    <Suspense
      fallback={
        <PageScaffold
          title={editing ? "Edit automation" : "New automation"}
          back={editing ? `/automations/${automationId}` : "/automations"}
          width="full"
        >
          <SkeletonList
            rows={4}
            label={editing ? "Loading the automation" : "Getting the steps ready"}
          />
        </PageScaffold>
      }
    >
      <AutomationEditor />
    </Suspense>
  );
}

/** Create and edit an automation on the canvas (owner: `ui-automation-editor`). */
export const automationEditorRoutes: RouteObject[] = [
  { path: "automations/new", element: <AutomationEditorRoute />, handle },
  { path: "automations/:automationId/edit", element: <AutomationEditorRoute />, handle },
];
