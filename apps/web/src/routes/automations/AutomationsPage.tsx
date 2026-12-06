import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import type { AutomationDto } from "@polvo/shared";
import { AgentAvatar, Button, Icon, RowGroup, StatusPill, Switch, useToast } from "@polvo/ui";
import { useState } from "react";
import { Link, useNavigate } from "react-router";

import { refusedIssues, useAutomations, useUpdateAutomation, type Agent } from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { agentSeed } from "../../lib/agents";
import { useAutomationContext } from "./parts";
import {
  STATUS_TONE,
  inSentence,
  lastRunLook,
  isScheduled,
  triggerWords,
  whenWords,
} from "./words";

import "./automations.css";

/**
 * The agent that does the work: the first one the automation asks. `agentOf` reads a step that
 * asks the main agent by reference as the space's main agent now.
 */
function workerOf(
  a: AutomationDto,
  agentOf: (node: AutomationDto["nodes"][number]) => Agent | undefined,
): Agent | undefined {
  for (const node of a.nodes) {
    if (node.type !== "core.prompt_agent" || typeof node.config.agentId !== "string") continue;
    const agent = agentOf(node);
    if (agent) return agent;
  }
  return undefined;
}

/** What the second line of a row says about the last run. */
function lastRunLine(a: AutomationDto): { text: string; tone: "muted" | "danger" | "warning" } {
  if (a.waitingRunId) return { text: "Needs your OK to go on", tone: "warning" };
  if (!a.lastRunAt || !a.lastRunStatus) return { text: "Never run", tone: "muted" };
  const when = inSentence(a.lastRunAt);
  const how = a.lastRunSummary ? ` · ${a.lastRunSummary}` : "";
  switch (a.lastRunStatus) {
    case "succeeded":
      return { text: `Ran ${when}${how}`, tone: "muted" };
    case "failed":
      return { text: `Didn't work ${when}${how}`, tone: "danger" };
    case "canceled":
      return { text: `Stopped ${when}${how}`, tone: "muted" };
    default:
      return { text: `Running now${how}`, tone: "muted" };
  }
}

function AutomationRow({
  a,
  worker,
  checked,
  onToggle,
}: {
  a: AutomationDto;
  /** The agent that does it, when it asks one: its face says how the automation is doing. */
  worker: Agent | undefined;
  checked: boolean;
  onToggle: (on: boolean) => void;
}) {
  const navigate = useNavigate();
  const reason = a.disabledReason ?? null;
  const last = lastRunLook(a);
  const line =
    reason && !a.enabled ? { text: reason.text, tone: "warning" as const } : lastRunLine(a);
  const when = [
    triggerWords(a),
    a.enabled && isScheduled(a) && a.nextRunAt
      ? `next ${whenWords(a.nextRunAt).toLowerCase()}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // The same states the rest of the app reports with: needs you, failed, working, asleep (off).
  const state = a.waitingRunId
    ? "needs-you"
    : last?.kind === "failed"
      ? "failed"
      : last?.kind === "going"
        ? "working"
        : checked
          ? "idle"
          : "sleeping";
  const cannotSwitchOn = !checked && reason !== null;

  return (
    <div className="auto-row" data-off={!checked || undefined}>
      <div className="auto-row__top">
        <Link className="auto-row__link" to={`/automations/${a.id}`}>
          <span className="auto-row__who" data-state={state} aria-hidden>
            {worker ? (
              <AgentAvatar seed={agentSeed(worker)} name={worker.name} size={44} state={state} />
            ) : (
              <Icon icon={LightningIcon} size={24} />
            )}
          </span>
          <span className="auto-row__text">
            <span className="auto-row__title">{a.name}</span>
            <span className="auto-row__when">{when}</span>
            {line.tone === "warning" || line.tone === "danger" ? (
              <StatusPill tone={STATUS_TONE[line.tone]}>
                {line.text}
              </StatusPill>
            ) : (
              <span className="auto-row__line">{line.text}</span>
            )}
          </span>
        </Link>
        <Switch
          className="auto-row__switch"
          aria-label={`${checked ? "Switch off" : "Switch on"} ${a.name}`}
          checked={checked}
          disabled={cannotSwitchOn}
          onCheckedChange={onToggle}
        />
      </div>
      {reason && !a.enabled ? (
        <div className="auto-row__fix">
          <span>
            {reason.kind === "needs_plugin" ? "It can't run until you do." : "Open it to see what."}
          </span>
          <Button
            size="sm"
            onClick={() =>
              void navigate(
                reason.kind === "needs_plugin" && reason.pluginId
                  ? `/plugins/${reason.pluginId}`
                  : `/automations/${a.id}/edit`,
              )
            }
          >
            {reason.kind === "needs_plugin" ? `Turn on ${reason.pluginName ?? "it"}` : "Fix it"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Route `/automations`: what runs by itself, whether it is on, how the last run went. */
export function AutomationsPage() {
  const automations = useAutomations();
  const { agentOf } = useAutomationContext();
  const update = useUpdateAutomation();
  const { toast } = useToast();
  const navigate = useNavigate();
  // The switch answers at once; the list catches up when the server has.
  const [pending, setPending] = useState<Record<string, boolean>>({});

  const toggle = (a: AutomationDto, enabled: boolean) => {
    setPending((p) => ({ ...p, [a.id]: enabled }));
    const settle = () =>
      setPending((p) => Object.fromEntries(Object.entries(p).filter(([id]) => id !== a.id)));
    update.mutate(
      { id: a.id, patch: { enabled } },
      {
        onSuccess: () =>
          toast({
            title: enabled ? `${a.name} is on` : `${a.name} is off`,
            description: enabled ? "It will report in your chats." : undefined,
            variant: "success",
          }),
        onError: (err) => {
          const first = refusedIssues(err)?.find((i) => i.severity === "error");
          toast({
            title: `${a.name} can't be switched on yet`,
            description: first?.message ?? "Something is missing. Open it to see what.",
            variant: "danger",
            action: { label: "Open it", onClick: () => void navigate(`/automations/${a.id}/edit`) },
          });
        },
        onSettled: settle,
      },
    );
  };

  return (
    <PageScaffold
      title="Automations"
      description="Work that starts by itself: on a schedule, or when something happens. One that is switched on reports in your chats."
      primaryAction={{ label: "New automation", to: "/automations/new" }}
    >
      <QueryView
        query={automations}
        label="automations"
        empty={{
          icon: <Icon icon={LightningIcon} size={40} weight="regular" />,
          title: "Nothing runs by itself yet",
          description:
            "An automation does a job on its own, like asking Researcher for a digest every morning, and tells you in your chats.",
          action: (
            <Button variant="primary" onClick={() => void navigate("/automations/new")}>
              New automation
            </Button>
          ),
        }}
      >
        {(list) => {
          const isOn = (a: AutomationDto) => pending[a.id] ?? a.enabled;
          const rank = (a: AutomationDto) => (a.waitingRunId ? 0 : 1);
          const on = list.filter(isOn).sort((x, y) => rank(x) - rank(y));
          const off = list.filter((a) => !isOn(a));
          const row = (a: AutomationDto) => (
            <AutomationRow
              key={a.id}
              a={a}
              worker={workerOf(a, agentOf)}
              checked={isOn(a)}
              onToggle={(v) => toggle(a, v)}
            />
          );
          return (
            <div className="auto-page">
              {on.length > 0 ? (
                <RowGroup title="On" aside={on.length}>
                  {on.map(row)}
                </RowGroup>
              ) : (
                <p className="auto-quiet">
                  Nothing is switched on. Switch one on below and it starts by itself.
                </p>
              )}
              {off.length > 0 ? (
                <RowGroup title="Off" aside={off.length}>
                  {off.map(row)}
                </RowGroup>
              ) : null}
              <RowGroup>
                <LinkRow
                  to="/automations/new"
                  icon={<Icon icon={SparkleIcon} />}
                  label="Start from a ready-made one"
                  description="Add one that is already built, then make it yours."
                />
              </RowGroup>
            </div>
          );
        }}
      </QueryView>
    </PageScaffold>
  );
}
