import { CalendarDotsIcon } from "@phosphor-icons/react/dist/csr/CalendarDots";
import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { CopyIcon } from "@phosphor-icons/react/dist/csr/Copy";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import type { AutomationDto, AutomationRunDto } from "@polvo/shared";
import {
  Banner,
  Button,
  ConfirmDialog,
  FormField,
  Icon,
  IconButton,
  NavRow,
  RowGroup,
  Sheet,
  SkeletonList,
  Switch,
  Textarea,
  useToast,
} from "@polvo/ui";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";

import {
  ApiError,
  refusedIssues,
  useAutomation,
  useAutomationRuns,
  useAutomations,
  useDeleteAutomation,
  useApplyAutomationUpdate,
  useDuplicateAutomation,
  useInvalidateSpace,
  useRunAutomationNow,
  useThreads,
  useUpdateAutomation,
  useWorkLoopGoals,
} from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { readingOrder } from "./editor/model/graph";
import { referenceNamer, stepSummary } from "./editor/model/words";
import { RunMark, StepGlyph, useAutomationContext } from "./parts";
import {
  AGENTS_PATH,
  FIRST_GOALS_DRAFT,
  WorkLoopGoals,
  WorkLoopLead,
  leadSettingsPath,
  needsGoals,
  needsLead,
  readsWorkStatus,
  useGoalsChat,
  useLeadGap,
} from "./WorkLoopGoals";
import {
  durationWords,
  isGoing,
  nextWords,
  pluginWords,
  runLine,
  runLook,
  triggerWords,
  whenWords,
} from "./words";

const SHOWN_STEPS = 5;
const SHOWN_RUNS = 6;
/** The ready-made routine that asks for the first goals once a day while there are none. */
const MORNING_BRIEF = "core/morning-brief";

/**
 * "When this, do that", drawn as the flow it is: what starts it at the top, then each step in
 * order on one thin line. An agent step is the agent itself; nothing sits in a box.
 */
function Sentence({ a }: { a: AutomationDto }) {
  const cx = useAutomationContext();
  const [all, setAll] = useState(false);
  const trigger = a.nodes.find((n) => n.kind === "trigger");
  const steps = useMemo(() => {
    if (!cx.catalog) return [];
    const graph = { nodes: a.nodes, edges: a.edges };
    const names = referenceNamer(graph, cx.catalog, cx.names);
    const byId = new Map(a.nodes.map((n) => [n.id, n]));
    return readingOrder(graph)
      .map((id) => byId.get(id))
      .filter((n): n is NonNullable<typeof n> => n !== undefined && n.kind !== "trigger")
      .map((node) => ({
        node,
        summary: stepSummary(node, cx.catalog!, cx.names, names),
      }));
  }, [a.nodes, a.edges, cx.catalog, cx.names]);
  const shown = all ? steps : steps.slice(0, SHOWN_STEPS);

  return (
    <section className="auto-sentence" aria-label="What it does">
      <ol className="auto-flow">
        <li className="auto-flow__step">
          <span className="auto-flow__rail">
            <StepGlyph look={trigger && cx.catalog ? cx.stepLookOf(trigger) : "clock"} />
          </span>
          <span className="auto-flow__text">
            <span className="polvo-label">When</span>
            <strong className="auto-flow__when">{triggerWords(a)}</strong>
          </span>
        </li>
        {cx.ready
          ? shown.map(({ node, summary }) => (
              <li key={node.id} className="auto-flow__step">
                <span className="auto-flow__rail">
                  <StepGlyph look={cx.stepLookOf(node)} agent={cx.agentOf(node)} />
                </span>
                <span className="auto-flow__text">
                  <span className="auto-flow__label">{node.label}</span>
                  <span className="auto-flow__summary">{summary}</span>
                </span>
              </li>
            ))
          : null}
      </ol>
      {!cx.ready ? (
        <SkeletonList rows={3} label="Loading the steps" />
      ) : steps.length === 0 ? (
        <p className="auto-quiet">Nothing yet. Open it to add what it should do.</p>
      ) : null}
      {steps.length > SHOWN_STEPS ? (
        <Button variant="ghost" size="sm" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer steps" : `Show all ${steps.length} steps`}
        </Button>
      ) : null}
    </section>
  );
}

/**
 * The words under "Its chat": true to what the routine will post. Waiting for a main agent in a
 * space with none (`noMainAgent`), for an agent in place of the gone one (`agentGone`), for its
 * agent to lead (`waitsForLead`: the agent's name), or for goals, it posts nothing. On with no
 * chat yet (a run that only checks opens none): the first run that does something opens it.
 */
export function chatRowWords(f: {
  thread: boolean;
  enabled: boolean;
  waitsForGoals: boolean;
  waitsForLead?: string | null;
  agentGone?: boolean;
  noMainAgent?: boolean;
}): string {
  if (f.noMainAgent) return "Runs post here once the space has a main agent.";
  if (f.agentGone) return "Runs post here once you choose an agent for it.";
  if (f.waitsForLead) return `Runs post here once ${f.waitsForLead} can lead.`;
  if (f.waitsForGoals) return "Runs post here once you have goals.";
  if (f.thread) return "Each run posts here, and you can answer from there.";
  return f.enabled
    ? "Its first run that starts work will post here."
    : "Switch it on and each run will post in your chats.";
}

/** Route `/automations/:automationId`: one automation, as a sentence you can act on. */
export function AutomationDetail() {
  const { automationId = "" } = useParams();
  const automation = useAutomation(automationId);
  const runs = useAutomationRuns(automationId);
  const threads = useThreads();
  const update = useUpdateAutomation();
  const runNow = useRunAutomationNow();
  const duplicate = useDuplicateAutomation();
  const remove = useDeleteAutomation();
  const takeUpdate = useApplyAutomationUpdate();
  const invalidate = useInvalidateSpace();
  const { toast } = useToast();
  const navigate = useNavigate();
  const workLoop = automation.data ? readsWorkStatus(automation.data) : false;
  const goals = useWorkLoopGoals(workLoop);
  const goalsChat = useGoalsChat(automation.data ?? { nodes: [] });
  // Only the Work loop's switch-on looks for the brief: the list is read once it is on this page.
  const gated = automation.data ? needsGoals(automation.data) : false;
  /** The Work loop waits for goals: its runs say nothing until they are set. */
  const waitsForGoals = gated && goals.data !== undefined && goals.data.state !== "set";
  /** The Work loop's agent can't lead, or is gone: no loop starts anything until that is fixed. */
  const leadGap = useLeadGap(automation.data ?? { nodes: [] });
  /** From v4 it also wakes no one meanwhile, so its runs say nothing (older copies do post). */
  const quiet = leadGap !== null && automation.data !== undefined && needsLead(automation.data);
  const waitsForLead = quiet && leadGap.state === "cannot_lead" ? leadGap.name : null;
  const agentGone = quiet && leadGap.state === "missing";
  const noMainAgent = quiet && leadGap.state === "no_main";
  const all = useAutomations();

  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [allRuns, setAllRuns] = useState(false);
  const [switchTo, setSwitchTo] = useState<boolean | null>(null);

  // A run that is going (or waiting for you) changes under us: look again every few seconds.
  const going = (runs.data ?? []).some(isGoing) || automation.data?.lastRunStatus === "running";
  const refetchRuns = runs.refetch;
  const refetchAutomation = automation.refetch;
  useEffect(() => {
    if (!going) return;
    const t = setInterval(() => {
      void refetchRuns();
      void refetchAutomation();
    }, 2000);
    return () => clearInterval(t);
  }, [going, refetchRuns, refetchAutomation]);

  const a = automation.data;
  const thread =
    (threads.data ?? []).find((t) => t.automationId === automationId) ??
    (automation.data?.threadId ? { id: automation.data.threadId } : undefined);
  const nodeOf = (id: string) => a?.nodes.find((n) => n.id === id);

  const start = (withNote?: string) =>
    runNow.mutate(
      { id: automationId, ...(withNote?.trim() ? { note: withNote.trim() } : {}) },
      {
        onSuccess: (run: AutomationRunDto) => {
          setNoteOpen(false);
          setNote("");
          void navigate(`/automations/${automationId}/runs/${run.id}`);
        },
        onError: (err) => {
          setNoteOpen(false);
          const first = refusedIssues(err)?.find((i) => i.severity === "error");
          toast({
            title: "It didn't start",
            description:
              first?.message ?? (err instanceof ApiError ? err.message : "Try again in a moment."),
            variant: "danger",
          });
        },
      },
    );

  /**
   * The words when the Work loop is switched on: without goals it starts nothing, so say so and
   * offer the chat that sets them; with the Morning brief off, suggest it in one sentence.
   */
  const switchedOn = (name: string) => {
    // A gone agent never gets here: the server refuses to switch on a routine whose agent is gone.
    // One that asks the main agent is switched on; it starts nothing until the space has one.
    if (leadGap?.state === "no_main") {
      toast({
        title: `${name} is on`,
        description:
          "It starts nothing until the space has a main agent. Open an agent and choose Make main agent.",
        variant: "success",
        action: { label: "Open agents", onClick: () => void navigate(AGENTS_PATH) },
      });
      return;
    }
    if (leadGap?.state === "cannot_lead") {
      // Before goals: without Can lead nothing starts, whatever the goals say.
      const { agentId, name: lead } = leadGap;
      toast({
        title: `${name} is on`,
        description: `It starts nothing until ${lead} can lead. Switch on Can lead in ${lead}'s settings.`,
        variant: "success",
        action: { label: "Open settings", onClick: () => void navigate(leadSettingsPath(agentId)) },
      });
      return;
    }
    const noGoals = waitsForGoals;
    const brief = (all.data ?? []).find((x) => x.source?.key === MORNING_BRIEF);
    const said = noGoals
      ? `It starts nothing until you set goals with ${goalsChat.name}.`
      : "It will report in your chats.";
    const why = noGoals ? "it asks for goals each morning" : "it sums up the board each morning";
    const suggest =
      !gated || !all.data || brief?.enabled
        ? ""
        : ` ${brief ? "Switch on" : "Add"} the Morning brief too: ${why}.`;
    toast({
      title: `${name} is on`,
      description: `${said}${suggest}`,
      variant: "success",
      ...(noGoals && goalsChat.available
        ? { action: { label: "Set goals", onClick: () => goalsChat.open(FIRST_GOALS_DRAFT) } }
        : {}),
    });
  };

  const toggle = (enabled: boolean) => {
    if (!a) return;
    setSwitchTo(enabled);
    update.mutate(
      { id: a.id, patch: { enabled } },
      {
        onSuccess: () =>
          enabled ? switchedOn(a.name) : toast({ title: `${a.name} is off`, variant: "success" }),
        onError: (err) => {
          const first = refusedIssues(err)?.find((i) => i.severity === "error");
          toast({
            title: `${a.name} can't be switched on yet`,
            description: first?.message ?? "Something is missing. Open it to see what.",
            variant: "danger",
            action: { label: "Open it", onClick: () => void navigate(`/automations/${a.id}/edit`) },
          });
        },
        onSettled: () => setSwitchTo(null),
      },
    );
  };

  const copy = () => {
    if (!a) return;
    duplicate.mutate(a, {
      onSuccess: (made) => {
        toast({
          title: `Made ${made.name}`,
          description: "The copy is off until you switch it on.",
          variant: "success",
        });
        void navigate(`/automations/${made.id}`);
      },
      onError: () => toast({ title: "Couldn't make a copy.", variant: "danger" }),
    });
  };

  const erase = () => {
    if (!a) return;
    remove.mutate(a.id, {
      onSuccess: async () => {
        await invalidate("threads");
        setConfirming(false);
        toast({ title: `${a.name} is deleted`, variant: "success" });
        void navigate("/automations", { replace: true });
      },
      onError: () => {
        setConfirming(false);
        toast({ title: "Couldn't delete it. Nothing was changed.", variant: "danger" });
      },
    });
  };

  const reason = a?.disabledReason ?? null;
  const checked = switchTo ?? a?.enabled ?? false;
  const running = a?.lastRunStatus === "running" && a.lastRunId;

  return (
    <PageScaffold
      title={a?.name ?? "Automation"}
      back="/automations"
      actions={
        <IconButton
          icon={<Icon icon={PencilSimpleIcon} />}
          aria-label="Edit"
          disabled={!a}
          onClick={() => void navigate(`/automations/${automationId}/edit`)}
        />
      }
    >
      <QueryView
        query={automation}
        label="this automation"
        empty={{ title: "Automation not found" }}
        isEmpty={() => false}
      >
        {(auto) => (
          <div className="auto-page auto-detail">
            {auto.waitingRunId ? (
              <Banner
                tone="warning"
                title="A run is waiting for your OK"
                action={
                  <Button
                    size="sm"
                    onClick={() =>
                      void navigate(`/automations/${auto.id}/runs/${auto.waitingRunId}`)
                    }
                  >
                    Answer
                  </Button>
                }
              >
                It stopped before a step that needs you to say yes.
              </Banner>
            ) : null}
            {reason ? (
              <Banner
                tone="warning"
                title={reason.text}
                action={
                  <Button
                    size="sm"
                    onClick={() =>
                      void navigate(
                        reason.kind === "needs_plugin" && reason.pluginId
                          ? `/plugins/${reason.pluginId}`
                          : `/automations/${auto.id}/edit`,
                      )
                    }
                  >
                    {reason.kind === "needs_plugin"
                      ? `Turn on ${reason.pluginName ?? "it"}`
                      : "Fix it"}
                  </Button>
                }
              >
                {reason.kind === "needs_plugin"
                  ? "A step uses it. Until then this can't be switched on or run."
                  : "Until then this can't be switched on or run."}
              </Banner>
            ) : null}
            {auto.source?.updateAvailable ? (
              <Banner
                tone="info"
                icon={<Icon icon={SparkleIcon} />}
                title="A newer version of this ready-made automation is out"
                action={
                  <>
                    {auto.source.edited ? null : (
                      <Button
                        size="sm"
                        loading={takeUpdate.isPending}
                        onClick={() =>
                          takeUpdate.mutate(
                            { id: auto.id },
                            {
                              onSuccess: () =>
                                toast({ title: "Updated to the plugin's new version", variant: "success" }),
                              onError: (err) =>
                                toast({
                                  title: "Couldn't update it",
                                  description: err instanceof ApiError ? err.message : "Try again in a moment.",
                                  variant: "danger",
                                }),
                            },
                          )
                        }
                      >
                        Take version {auto.source.latestVersion}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant={auto.source.edited ? undefined : "ghost"}
                      onClick={() => void navigate(`/automations/${auto.id}/edit?update=1`)}
                    >
                      See what changed
                    </Button>
                  </>
                }
              >
                {auto.source.edited
                  ? "Your changes are kept until you choose to take it."
                  : "You haven't changed yours."}
              </Banner>
            ) : null}

            <Sentence a={auto} />

            <div className="auto-actions">
              {running ? (
                <Button
                  variant="sky"
                  leadingIcon={<Icon icon={PlayIcon} weight="fill" />}
                  onClick={() => void navigate(`/automations/${auto.id}/runs/${auto.lastRunId}`)}
                >
                  See the run that's going
                </Button>
              ) : (
                <Button
                  variant="sky"
                  leadingIcon={<Icon icon={PlayIcon} weight="fill" />}
                  loading={runNow.isPending && !noteOpen}
                  disabled={reason !== null}
                  onClick={() => start()}
                >
                  Run it now
                </Button>
              )}
              {!running && reason === null ? (
                <Button variant="ghost" onClick={() => setNoteOpen(true)}>
                  Run with a note
                </Button>
              ) : null}
            </div>

            {workLoop ? <WorkLoopLead a={auto} /> : null}
            {workLoop ? <WorkLoopGoals a={auto} goals={goals} /> : null}

            <RowGroup title="State">
              <FormField
                layout="row"
                label="Switched on"
                description={
                  checked
                    ? "It runs by itself and reports in your chats."
                    : reason
                      ? `${reason.text}, so it can't be switched on yet.`
                      : (auto.offReason ?? "Off. It only runs when you press Run it now.")
                }
              >
                {({ labelId }) => (
                  <Switch
                    aria-labelledby={labelId}
                    checked={checked}
                    disabled={reason !== null && !checked}
                    onCheckedChange={toggle}
                  />
                )}
              </FormField>
              <NavRow
                icon={<Icon icon={CalendarDotsIcon} />}
                label="Next run"
                value={nextWords(auto)}
              />
              {thread ? (
                <LinkRow
                  to={`/chat/${thread.id}`}
                  icon={<Icon icon={ChatCircleIcon} />}
                  label="Its chat"
                  description={chatRowWords({ thread: true, enabled: auto.enabled, waitsForGoals, waitsForLead, agentGone, noMainAgent })}
                />
              ) : (
                <NavRow
                  icon={<Icon icon={ChatCircleIcon} />}
                  label="Its chat"
                  description={chatRowWords({ thread: false, enabled: auto.enabled, waitsForGoals, waitsForLead, agentGone, noMainAgent })}
                />
              )}
              {auto.source ? (
                <LinkRow
                  to={`/automations/${auto.id}/edit`}
                  icon={<Icon icon={SparkleIcon} />}
                  label="Ready-made"
                  description={`From the ${pluginWords(auto.source.plugin)} plugin${auto.source.edited ? ", changed by you" : ""}`}
                  value={auto.source.updateAvailable ? "Update available" : undefined}
                />
              ) : null}
            </RowGroup>

            <QueryView
              query={runs}
              label="runs"
              empty={{
                title: "No runs yet",
                description: "Press Run it now to try it. Every run is kept here.",
              }}
            >
              {(list) => {
                const shown = allRuns ? list : list.slice(0, SHOWN_RUNS);
                return (
                  <div className="auto-runs">
                    <RowGroup title="Recent runs" aside={list.length}>
                      {shown.map((r) => {
                        const look = runLook(r);
                        const line = runLine(r, nodeOf);
                        const took = durationWords(r.startedAt, r.finishedAt);
                        return (
                          <LinkRow
                            key={r.id}
                            to={`/automations/${auto.id}/runs/${r.id}`}
                            icon={<RunMark look={look} />}
                            label={`${whenWords(r.startedAt)}`}
                            description={[look.label, line].filter(Boolean).join(" · ")}
                            value={look.kind === "done" ? (took ?? undefined) : undefined}
                          />
                        );
                      })}
                    </RowGroup>
                    {list.length > SHOWN_RUNS ? (
                      <Button variant="ghost" size="sm" onClick={() => setAllRuns((v) => !v)}>
                        {allRuns ? "Show fewer runs" : `Show all ${list.length} runs`}
                      </Button>
                    ) : null}
                  </div>
                );
              }}
            </QueryView>

            <RowGroup>
              <NavRow
                icon={<Icon icon={CopyIcon} />}
                label="Make a copy"
                description="Same steps, switched off, so you can change it freely."
                onClick={copy}
                disabled={duplicate.isPending}
              />
              <NavRow
                tone="danger"
                icon={<Icon icon={TrashIcon} />}
                label="Delete this automation"
                onClick={() => setConfirming(true)}
              />
            </RowGroup>

            <Sheet
              open={noteOpen}
              onClose={() => setNoteOpen(false)}
              title="Run it now"
              description="Add a note if you want the first step to know something about this run."
              footer={
                <>
                  <Button variant="ghost" onClick={() => setNoteOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="sky"
                    leadingIcon={<Icon icon={PlayIcon} weight="fill" />}
                    loading={runNow.isPending}
                    onClick={() => start(note)}
                  >
                    Run it now
                  </Button>
                </>
              }
            >
              <Textarea
                label="Note"
                value={note}
                maxLength={500}
                rows={3}
                placeholder="For example: focus on pricing this time"
                hint="Optional. Leave it empty to just run it."
                onChange={(e) => setNote(e.target.value)}
              />
            </Sheet>
            <ConfirmDialog
              open={confirming}
              onClose={() => setConfirming(false)}
              onConfirm={erase}
              loading={remove.isPending}
              title={`Delete ${auto.name}?`}
              description={`It stops for good. Its chat and its ${runs.data?.length ?? 0} past runs are removed too. This can't be undone.`}
              confirmLabel={`Delete ${auto.name}`}
              irreversible
            />
          </div>
        )}
      </QueryView>
    </PageScaffold>
  );
}
