import type { AutomationDto, AutomationRunDto } from "@polvo/shared";
import {
  Banner,
  Button,
  ConfirmDialog,
  FormField,
  IconButton,
  NavRow,
  RowGroup,
  Sheet,
  SkeletonList,
  Switch,
  Textarea,
  useToast,
} from "@polvo/ui";
import { Copy, MessageCircle, Pencil, Play, Sparkles, Trash2, CalendarClock } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";

import {
  ApiError,
  refusedIssues,
  useAutomation,
  useAutomationRuns,
  useDeleteAutomation,
  useDuplicateAutomation,
  useInvalidateSpace,
  useRunAutomationNow,
  useThreads,
  useUpdateAutomation,
} from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { readingOrder } from "./editor/model/graph";
import { referenceNamer, stepSummary } from "./editor/model/words";
import { RunMark, StepGlyph, useAutomationContext } from "./parts";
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

/** "When this, do that": the trigger as a sentence, then what it does, in order. */
function Sentence({ a }: { a: AutomationDto }) {
  const cx = useAutomationContext();
  const [all, setAll] = useState(false);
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
      <p className="auto-sentence__when">
        <span className="auto-sentence__word">When</span>
        <strong>{triggerWords(a)}</strong>
      </p>
      <p className="auto-sentence__word auto-sentence__then">Then, in order</p>
      {!cx.ready ? (
        <SkeletonList rows={3} label="Loading the steps" />
      ) : steps.length === 0 ? (
        <p className="auto-quiet">Nothing yet. Open it to add what it should do.</p>
      ) : (
        <ol className="auto-sentence__do">
          {shown.map(({ node, summary }) => (
            <li key={node.id} className="auto-do">
              <StepGlyph look={cx.stepLookOf(node)} agent={cx.agentOf(node)} />
              <span className="auto-do__text">
                <span className="auto-do__label">{node.label}</span>
                <span className="auto-do__summary">{summary}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      {steps.length > SHOWN_STEPS ? (
        <Button variant="ghost" size="sm" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer steps" : `Show all ${steps.length} steps`}
        </Button>
      ) : null}
    </section>
  );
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
  const invalidate = useInvalidateSpace();
  const { toast } = useToast();
  const navigate = useNavigate();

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

  const toggle = (enabled: boolean) => {
    if (!a) return;
    setSwitchTo(enabled);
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
          icon={<Pencil />}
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
                icon={<Sparkles />}
                title="A newer version of this ready-made automation is out"
                action={
                  <Button size="sm" onClick={() => void navigate(`/automations/${auto.id}/edit`)}>
                    See what changed
                  </Button>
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
                  variant="primary"
                  leadingIcon={<Play />}
                  onClick={() => void navigate(`/automations/${auto.id}/runs/${auto.lastRunId}`)}
                >
                  See the run that's going
                </Button>
              ) : (
                <Button
                  variant="primary"
                  leadingIcon={<Play />}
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
              <NavRow icon={<CalendarClock />} label="Next run" value={nextWords(auto)} />
              {thread ? (
                <LinkRow
                  to={`/chat/${thread.id}`}
                  icon={<MessageCircle />}
                  label="Its chat"
                  description="Each run posts here, and you can answer from there."
                />
              ) : (
                <NavRow
                  icon={<MessageCircle />}
                  label="Its chat"
                  description="Switch it on and each run will post in your chats."
                />
              )}
              {auto.source ? (
                <LinkRow
                  to={`/automations/${auto.id}/edit`}
                  icon={<Sparkles />}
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
                icon={<Copy />}
                label="Make a copy"
                description="Same steps, switched off, so you can change it freely."
                onClick={copy}
                disabled={duplicate.isPending}
              />
              <NavRow
                tone="danger"
                icon={<Trash2 />}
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
                    variant="primary"
                    leadingIcon={<Play />}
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
            />
          </div>
        )}
      </QueryView>
    </PageScaffold>
  );
}
