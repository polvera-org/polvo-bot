import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { StopIcon } from "@phosphor-icons/react/dist/csr/Stop";
import type { AutomationNode, AutomationRunDto, NodeRunDto } from "@polvo/shared";
import {
  AgentAvatar,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Icon,
  Markdown,
  NavRow,
  RowGroup,
  Skeleton,
  SkeletonList,
  useToast,
  type AgentAvatarState,
} from "@polvo/ui";
import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";

import {
  useAutomation,
  useCancelAutomationRun,
  useDecideAutomationStep,
  useLiveAutomationRun,
  useRunAutomationNow,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { agentSeed } from "../../lib/agents";
import { readingOrder } from "./editor/model/graph";
import { RunMark, useAutomationContext } from "./parts";
import { StepItem } from "./RunSteps";
import {
  asksOwner,
  costWords,
  durationWords,
  isChoice,
  isGoing,
  isWaiting,
  runCost,
  runLook,
  troubleOf,
  whenWords,
} from "./words";

const STARTED_BY: Record<string, string> = {
  schedule: "on its schedule",
  manual: "by you",
  slack: "by a Slack message",
};

/**
 * A step that waits for the owner: the question and the two answers, right here. A plain consent
 * card: the ink edge, the words, yes in ink. No character on it; nothing here should charm a yes.
 */
function Approval({ runId, step, label }: { runId: string; step: NodeRunDto; label: string }) {
  const decide = useDecideAutomationStep(runId);
  const { toast } = useToast();
  const answer = (decision: "approve" | "deny") =>
    decide.mutate(
      { nodeId: step.nodeId, decision },
      {
        onError: () =>
          toast({
            title: "That didn't go through",
            description: "It may have moved on already. The run below shows where it is.",
            variant: "danger",
          }),
      },
    );
  return (
    <Card variant="consent" role="region" className="auto-ask" aria-label="Waiting for your OK">
      <p className="auto-ask__status">
        <Icon icon={HandPalmIcon} size={14} />
        {label} is waiting for you
      </p>
      <div className="auto-ask__question">
        <Markdown compact>{step.summary || "Shall it go on?"}</Markdown>
      </div>
      <div className="auto-ask__buttons">
        <Button
          variant="primary"
          loading={decide.isPending && decide.variables?.decision === "approve"}
          disabled={decide.isPending}
          onClick={() => answer("approve")}
        >
          Yes, go on
        </Button>
        <Button disabled={decide.isPending} onClick={() => answer("deny")}>
          No, stop
        </Button>
      </div>
    </Card>
  );
}

function Hero({
  run,
  nodes,
  agent,
  firstFailed,
  onStop,
  stopping,
}: {
  run: AutomationRunDto;
  nodes: AutomationNode[];
  agent: { name: string; avatarSeed: string | null } | undefined;
  firstFailed: NodeRunDto | undefined;
  onStop: () => void;
  stopping: boolean;
}) {
  const look = runLook(run);
  const steps = run.nodes.filter((n) => n.status !== "skipped");
  const doneCount = steps.filter((n) => n.status === "succeeded").length;
  const took = durationWords(run.startedAt, run.finishedAt);
  const cost = costWords(run.costMicrousd || runCost(run));
  const failedNode = firstFailed && nodes.find((n) => n.id === firstFailed.nodeId);

  let title: string;
  let detail: string | null = null;
  switch (look.kind) {
    case "going":
      title = agent ? `${agent.name} is working` : "Running";
      detail = `${doneCount} of ${steps.length} steps done`;
      break;
    case "waiting":
      title = "Waiting for your OK";
      detail = "Nothing goes further until you answer.";
      break;
    case "done":
      title = run.partial ? "Done, but not every step worked" : "Done";
      detail = run.partial
        ? "The steps that were allowed to fail are marked below."
        : took
          ? `It took ${took}.`
          : null;
      break;
    case "failed":
      title = `Stopped at ${failedNode?.label || firstFailed?.label || "a step"}`;
      detail = firstFailed ? troubleOf(firstFailed, failedNode).what : null;
      break;
    case "declined":
      title = "You said no";
      detail = "Nothing was done after that.";
      break;
    case "stopped":
      title = "You stopped it";
      detail = "What had finished is kept below.";
      break;
    case "missed":
      title = "This run didn't happen";
      detail = run.missedReason ?? null;
      break;
  }

  // The agent says how it went with its face; the words beside it say the same.
  const EXPRESSION: Record<typeof look.kind, AgentAvatarState> = {
    going: "working",
    waiting: "needs-you",
    done: "done",
    failed: "failed",
    // a no, or a stop, is the owner's choice: nothing broke
    declined: "idle",
    stopped: "idle",
    // polvo was closed when it was due
    missed: "sleeping",
  };

  return (
    <section className="auto-hero" data-kind={look.kind} aria-label="How this run went">
      {agent ? (
        <AgentAvatar seed={agentSeed(agent)} size={72} state={EXPRESSION[look.kind]} />
      ) : (
        <RunMark look={look} size="lg" />
      )}
      <div className="auto-hero__text">
        <h2 className="auto-hero__title">{title}</h2>
        {detail ? <p className="auto-hero__detail">{detail}</p> : null}
        <p className="auto-hero__meta">
          Started {whenWords(run.startedAt).toLowerCase()}{" "}
          {STARTED_BY[run.trigger] ?? `by ${run.trigger}`}
          {cost ? ` · ${cost}` : ""}
        </p>
        {run.note ? <p className="auto-hero__meta">Your note: “{run.note}”</p> : null}
      </div>
      {isGoing(run) ? (
        <Button
          size="sm"
          leadingIcon={<Icon icon={StopIcon} weight="fill" />}
          loading={stopping}
          onClick={onStop}
          className="auto-hero__stop"
        >
          Stop
        </Button>
      ) : null}
    </section>
  );
}

/** Route `/automations/:automationId/runs/:runId`: what one run did, step by step. */
export function AutomationRun() {
  const { automationId = "", runId = "" } = useParams();
  const run = useLiveAutomationRun(runId);
  const automation = useAutomation(automationId);
  const cx = useAutomationContext();
  const cancel = useCancelAutomationRun(runId);
  const runNow = useRunAutomationNow();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [confirmStop, setConfirmStop] = useState(false);

  const a = automation.data;
  const r = run.data;

  // The steps in the order the automation reads. Steps it no longer has go last.
  const ordered = useMemo(() => {
    if (!r) return [];
    if (!a) return r.nodes;
    const order = readingOrder({ nodes: a.nodes, edges: a.edges });
    const rank = (id: string) => {
      const i = order.indexOf(id);
      return i === -1 ? order.length : i;
    };
    return [...r.nodes].sort((x, y) => rank(x.nodeId) - rank(y.nodeId));
  }, [r, a]);

  const again = () =>
    runNow.mutate(
      { id: automationId },
      {
        onSuccess: (next) => void navigate(`/automations/${automationId}/runs/${next.id}`),
        onError: (err) =>
          toast({
            title: "It didn't start",
            description: err instanceof Error ? err.message : "Try again in a moment.",
            variant: "danger",
          }),
      },
    );

  const stop = () =>
    cancel.mutate(undefined, {
      onSuccess: () => {
        setConfirmStop(false);
        toast({ title: "Run stopped", variant: "success" });
      },
      onError: () => {
        setConfirmStop(false);
        toast({ title: "Couldn't stop it. It may have just finished.", variant: "danger" });
      },
    });

  const waiting = r ? r.nodes.filter(asksOwner) : [];
  const firstFailed = r?.nodes.find((n) => n.status === "failed");
  const broke = r && r.status === "failed" && firstFailed && !isChoice(firstFailed);
  const agentNode = a?.nodes.find((n) => n.type === "core.prompt_agent");
  const agent = agentNode ? cx.agentOf(agentNode) : undefined;
  const labelOf = (id: string) =>
    a?.nodes.find((n) => n.id === id)?.label ||
    r?.nodes.find((n) => n.nodeId === id)?.label ||
    "A step";

  return (
    <PageScaffold
      title={a?.name ?? "Run"}
      subtitle={r ? whenWords(r.startedAt) : undefined}
      back={`/automations/${automationId}`}
    >
      {run.isPending ? (
        <div className="auto-page" aria-busy>
          <Skeleton shape="rect" height={96} />
          <Skeleton shape="rect" height={220} />
        </div>
      ) : run.isError || !r ? (
        <Banner
          tone="danger"
          title="Couldn't open this run."
          action={
            <Button size="sm" onClick={() => void run.refetch()}>
              Try again
            </Button>
          }
        >
          It may have been deleted with its automation.
        </Banner>
      ) : (
        <div className="auto-page auto-run">
          <Hero
            run={r}
            nodes={a?.nodes ?? []}
            agent={agent}
            firstFailed={firstFailed}
            onStop={() => setConfirmStop(true)}
            stopping={cancel.isPending}
          />

          {isWaiting(r)
            ? waiting.map((step) => (
                <Approval key={step.nodeId} runId={r.id} step={step} label={labelOf(step.nodeId)} />
              ))
            : null}

          {broke && firstFailed ? (
            <Banner
              tone="danger"
              title="What to do next"
              action={
                <Button
                  size="sm"
                  leadingIcon={<Icon icon={ArrowCounterClockwiseIcon} />}
                  loading={runNow.isPending}
                  onClick={again}
                >
                  Run it again
                </Button>
              }
            >
              {
                troubleOf(
                  firstFailed,
                  a?.nodes.find((n) => n.id === firstFailed.nodeId),
                ).next
              }
            </Banner>
          ) : null}

          <RowGroup
            className="auto-flow-group"
            title="What happened"
            aside={`${ordered.filter((n) => n.status === "succeeded").length} of ${ordered.length} done`}
          >
            {!a || !cx.ready ? (
              <SkeletonList rows={3} label="Loading the steps" />
            ) : (
              <ol className="auto-steps">
                {ordered.map((step) => (
                  <StepItem
                    key={step.nodeId}
                    step={step}
                    node={a.nodes.find((n) => n.id === step.nodeId)}
                    startOpen={step.status === "failed" || asksOwner(step)}
                    threadId={a.threadId ?? null}
                  />
                ))}
              </ol>
            )}
          </RowGroup>

          {!isGoing(r) ? (
            <RowGroup>
              <NavRow
                icon={<Icon icon={PlayIcon} />}
                label="Run it again"
                description={
                  r.missedReason
                    ? "Do what this run should have done, now."
                    : "Starts a new run with the same steps."
                }
                disabled={runNow.isPending || (a?.disabledReason ?? null) !== null}
                onClick={again}
              />
            </RowGroup>
          ) : null}

          <ConfirmDialog
            open={confirmStop}
            onClose={() => setConfirmStop(false)}
            onConfirm={stop}
            loading={cancel.isPending}
            title="Stop this run?"
            description="Steps that are working stop now. What already finished is kept, and nothing after it happens."
            confirmLabel="Stop the run"
          />
        </div>
      )}
    </PageScaffold>
  );
}
