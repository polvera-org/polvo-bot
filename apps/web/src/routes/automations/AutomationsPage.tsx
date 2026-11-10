import { Badge, Button, ListGroup, ListRow, PageHeader, Switch } from "@polvo/ui";
import { Plus, Workflow } from "lucide-react";
import { useNavigate } from "react-router";

import { isRoutine } from "@polvo/shared";

import { useAutomations, useUpdateAutomation } from "../../api";
import { QueryView } from "../../components/QueryView";
import { relativeDay } from "../../lib/dates";
import { signals } from "../../lib/signals";

/** Route `/automations`: small node graphs started by a schedule or an incoming message. */
export function AutomationsPage() {
  const automations = useAutomations();
  const update = useUpdateAutomation();
  const navigate = useNavigate();
  return (
    <section className="page page--reading">
      <PageHeader
        title="Automations"
        description="Triggers start them, actions do the work. Routines are installed ones you switched on."
        primaryAction={
          <Button
            variant="primary"
            leadingIcon={<Plus />}
            disabled
            title="The editor arrives in a later step"
          >
            New automation
          </Button>
        }
      />
      <QueryView
        query={automations}
        label="automations"
        empty={{ icon: <Workflow />, title: "No automations yet" }}
      >
        {(list) => (
          <ListGroup title={`${list.length} automations`} sticky={false}>
            {list.map((a) => (
              <ListRow
                key={a.id}
                title={a.name}
                subtitle={
                  a.lastRunAt
                    ? `Last run ${relativeDay(a.lastRunAt).toLowerCase()} · ${a.lastRunStatus ?? ""}`
                    : "Never run"
                }
                signals={signals(
                  isRoutine(a) && (
                    <Badge key="r" variant="accent">
                      Routine
                    </Badge>
                  ),
                  a.lastRunStatus === "failed" && (
                    <Badge key="f" variant="danger">
                      Failed
                    </Badge>
                  ),
                )}
                trailing={
                  <Switch
                    aria-label={`${a.enabled ? "Disable" : "Enable"} ${a.name}`}
                    checked={a.enabled}
                    onCheckedChange={(enabled) => update.mutate({ id: a.id, patch: { enabled } })}
                  />
                }
                onClick={() => void navigate(`/automations/${a.id}`)}
              />
            ))}
          </ListGroup>
        )}
      </QueryView>
    </section>
  );
}
