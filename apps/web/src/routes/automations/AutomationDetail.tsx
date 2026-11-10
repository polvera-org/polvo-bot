import {
  Badge,
  Button,
  IconButton,
  ListGroup,
  ListRow,
  Property,
  PropertyList,
  useToast,
} from "@polvo/ui";
import { Pencil, Play } from "lucide-react";
import { useNavigate, useParams } from "react-router";

import { useAutomation, useAutomationRuns, useRunAutomation } from "../../api";
import { QueryView } from "../../components/QueryView";
import { formatStamp } from "../../lib/dates";
import { PageScaffold } from "../../components/PageScaffold";

const RUN_VARIANT = {
  queued: "neutral",
  running: "accent",
  succeeded: "success",
  failed: "danger",
  canceled: "neutral",
} as const;

/** Route `/automations/:automationId`: nodes in order and recent runs. The canvas comes later. */
export function AutomationDetail() {
  const { automationId = "" } = useParams();
  const automation = useAutomation(automationId);
  const runs = useAutomationRuns(automationId);
  const run = useRunAutomation();
  const toast = useToast();
  const navigate = useNavigate();

  const name = automation.data?.name;
  return (
    <PageScaffold
      title={name ?? "Automation"}
      subtitle={automation.data?.description || undefined}
      back="/automations"
      actions={
        <>
          <IconButton
            icon={<Pencil />}
            aria-label="Edit"
            onClick={() => void navigate(`/automations/${automationId}/edit`)}
          />
          <Button
            variant="primary"
            size="sm"
            leadingIcon={<Play />}
            loading={run.isPending}
            disabled={!automation.data}
            onClick={() =>
              run.mutate(automationId, {
                onSuccess: () => toast.toast({ title: "Run started", variant: "success" }),
                onError: () => toast.toast({ title: "Couldn't start the run.", variant: "danger" }),
              })
            }
          >
            Run now
          </Button>
        </>
      }
    >
      <QueryView
        query={automation}
        label="this automation"
        empty={{ title: "Automation not found" }}
        isEmpty={() => false}
      >
        {(a) => (
          <>
            <PropertyList>
              <Property label="State">{a.enabled ? "On" : "Off"}</Property>
              <Property label="Installed by">{a.installedBy ?? "You"}</Property>
              <Property label="Last run">
                {a.lastRunAt ? formatStamp(a.lastRunAt) : "Never"}
              </Property>
            </PropertyList>
            <ListGroup title="Steps" sticky={false}>
              {a.nodes.map((n) => (
                <ListRow
                  key={n.id}
                  title={n.label}
                  subtitle={n.type}
                  signals={[<Badge key="k">{n.kind}</Badge>]}
                />
              ))}
            </ListGroup>
            <QueryView query={runs} label="runs" empty={{ title: "No runs yet" }}>
              {(list) => (
                <ListGroup title="Recent runs" sticky={false}>
                  {list.map((r) => (
                    <ListRow
                      key={r.id}
                      onClick={() => void navigate(`/automations/${automationId}/runs/${r.id}`)}
                      title={formatStamp(r.startedAt)}
                      subtitle={`Started by ${r.trigger}`}
                      signals={[
                        <Badge key="s" variant={RUN_VARIANT[r.status]} dot>
                          {r.status}
                        </Badge>,
                      ]}
                    />
                  ))}
                </ListGroup>
              )}
            </QueryView>
          </>
        )}
      </QueryView>
    </PageScaffold>
  );
}
