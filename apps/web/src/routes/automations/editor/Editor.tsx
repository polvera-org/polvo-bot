// The editor itself: the flow (or the list), the step being edited beside it, a quiet strip with
// the name and on/off, and a footer that says what is left and saves. Everything the owner does
// goes through `useHistory`, so Undo always works, and the work is kept on this device as a draft.
import { ArrowUUpLeftIcon } from "@phosphor-icons/react/dist/csr/ArrowUUpLeft";
import { ArrowUUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUUpRight";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { SlidersHorizontalIcon } from "@phosphor-icons/react/dist/csr/SlidersHorizontal";
import { StopIcon } from "@phosphor-icons/react/dist/csr/Stop";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/csr/WarningCircle";
import type { AutomationNode, GraphIssue } from "@polvo/shared";
import { findTemplates } from "@polvo/shared";
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  Icon,
  IconButton,
  Input,
  Popover,
  SegmentedControl,
  SidePanelLayout,
  Switch,
  useToast,
} from "@polvo/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useSearchParams } from "react-router";

import {
  ApiError,
  refusedIssues,
  useApplyAutomationUpdate,
  useAutomationUpdatePreview,
  useCreateAutomation,
  useDeleteAutomation,
  useSpaceSettings,
  useUpdateAutomation,
  type Agent,
  type Automation,
  type EditorCatalog,
  type Workspace,
} from "../../../api";
import { LeaveDialog } from "../../../components/LeaveGuard";
import { PageScaffold } from "../../../components/PageScaffold";
import { useIsPhone } from "../../../lib/viewport";
import { useActiveSpaceId } from "../../../state/activeSpace";
import { agentNamesOf } from "../parts";
import { AddStepSheet } from "./AddStep";
import { EditorContext, type EditorApi } from "./context";
import type { RefNames } from "./fields";
import { Flow } from "./Flow";
import { FlowList } from "./FlowList";
import { useRunNow, useValidation } from "./hooks";
import {
  clearDraft,
  draftKey,
  readDraft,
  sameDoc,
  writeDraft,
  type EditorDoc,
} from "./model/draft";
import {
  addConnection,
  layout,
  moveStep,
  moveStepTo,
  nodeById,
  removeStep,
  replaceNode,
  upstreamOf,
  type Graph,
  type Slot,
} from "./model/graph";
import { useHistory } from "./model/history";
import { addOptions, addStep, suggestName, type AddOption } from "./model/steps";
import { referenceOptions, stepSummary } from "./model/words";
import { SettingsSheet, anyDifference, differences } from "./Settings";
import { StepPanel, issueText } from "./StepPanel";

import "./editor.css";

export interface EditorProps {
  catalog: EditorCatalog;
  agents: Agent[];
  workspaces: Workspace[];
  /** The saved automation; null for a new one that is not saved yet. */
  automation: Automation | null;
  /** Where a new one starts (from the sentence, or a kept draft). */
  initial?: EditorDoc;
  /** The start came from a kept draft. */
  restoredDraft?: boolean;
  /** New only: throw the draft away and start from the sentence again. */
  onStartOver?: () => void;
}

type View = "flow" | "list";
const VIEW_KEY = "polvo.automationEditor.view";
const readView = (): View => {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "list" ? "list" : "flow";
  } catch {
    return "flow";
  }
};

export function Editor({
  catalog,
  agents,
  workspaces,
  automation: savedAutomation,
  initial,
  restoredDraft,
  onStartOver,
}: EditorProps) {
  const navigate = useNavigate();
  const phone = useIsPhone();
  const { toast } = useToast();
  const spaceId = useActiveSpaceId();
  const createAutomation = useCreateAutomation();
  const updateAutomation = useUpdateAutomation();
  const deleteAutomation = useDeleteAutomation();
  const applyUpdate = useApplyAutomationUpdate();

  const [automation, setAutomation] = useState<Automation | null>(savedAutomation);
  const key = draftKey(spaceId, automation?.id ?? null);
  const mainAgentId = useSpaceSettings().data?.mainAgentId ?? null;
  const agentNames = useMemo(() => agentNamesOf(agents, mainAgentId), [agents, mainAgentId]);

  const [saved, setSaved] = useState<EditorDoc | null>(() =>
    savedAutomation ? docOf(savedAutomation) : null,
  );
  const [start] = useState(() => {
    if (!savedAutomation) return { doc: initial!, restored: restoredDraft === true };
    const d = readDraft(key);
    const base = docOf(savedAutomation);
    const usable = d && d.baseUpdatedAt === savedAutomation.updatedAt && !sameDoc(d.doc, base);
    return usable ? { doc: d.doc, restored: true } : { doc: base, restored: false };
  });
  const history = useHistory<EditorDoc>(start.doc);
  const doc = history.value;
  const graph = doc.graph;
  const [restored, setRestored] = useState(start.restored);
  const dirty = saved ? !sameDoc(doc, saved) : true;

  // `?update=1` (the detail page's "See what changed"): open where the update can be taken.
  // `?step=<id>` (the Work loop's "Choose an agent"): open on that step's settings.
  const [search] = useSearchParams();
  const [selected, setSelected] = useState<string | null>(() => search.get("step"));
  const [addSlot, setAddSlot] = useState<Slot | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(() => search.get("update") === "1");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [onRefused, setOnRefused] = useState<GraphIssue[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [viewPref, setViewPref] = useState<View>(readView);
  const view: View = phone ? "list" : viewPref;
  const allowLeave = useRef(false);

  const { issues, checking } = useValidation(graph, savedAutomation?.issues);
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  const runNow = useRunNow(automation?.id ?? null);

  // ---------- names for results of earlier steps ----------

  const names = useMemo((): RefNames => {
    const byRaw = new Map<string, string>();
    const byName = new Map<string, string>();
    const everyone = new Set(graph.nodes.map((n) => n.id));
    const { main, more } = referenceOptions(graph, "__all", everyone, catalog, agentNames);
    for (const o of [...main, ...more]) {
      if (byRaw.has(o.raw)) continue;
      let name = o.label;
      if (byName.has(name)) name = `${o.label} (${o.group})`;
      for (let i = 2; byName.has(name); i++) name = `${o.label} (${i})`;
      byRaw.set(o.raw, name);
      byName.set(name, o.raw);
    }
    const nameOf = (raw: string) => {
      const exact = byRaw.get(raw.replace(/\s+/g, ""));
      if (exact) return exact;
      const ref = findTemplates(raw)[0]?.ref;
      if (ref?.kind === "node")
        return byRaw.get(
          `{{nodes.${ref.nodeId}.output${ref.path.length ? `.${ref.path.join(".")}` : ""}}}`,
        );
      return undefined;
    };
    return { nameOf, rawOf: (name) => byName.get(name) };
  }, [graph, catalog, agentNames]);

  // ---------- changes ----------

  const setGraph = useCallback(
    (fn: (g: Graph) => Graph, k?: string) =>
      history.set((d) => {
        const g = fn(d.graph);
        if (g === d.graph) return d;
        return { ...d, graph: g, name: d.nameTouched ? d.name : nameFor(g, agentNames) || d.name };
      }, k),
    [history, agentNames],
  );
  const setDoc = useCallback(
    (patch: Partial<EditorDoc>, k?: string) => history.set((d) => ({ ...d, ...patch }), k),
    [history],
  );

  const add = (slot: Slot, option: AddOption) => {
    const r = addStep(graph, slot, option, catalog, agentNames);
    setGraph(() => r.graph);
    setAddSlot(null);
    // The new step opens, ready to fill in.
    setSelected(r.id);
  };

  const remove = (id: string) => {
    const node = nodeById(graph, id);
    if (!node) return;
    const { removed } = removeStep(graph, id);
    setGraph((g) => removeStep(g, id).graph);
    if (selected && removed.includes(selected)) setSelected(null);
    toast({
      title:
        removed.length > 1
          ? `Removed “${node.label}” and ${removed.length - 1 === 1 ? "the step" : `${removed.length - 1} steps`} on its otherwise path`
          : `Removed “${node.label}”`,
      action: { label: "Undo", onClick: history.undo },
    });
  };

  const api: EditorApi = {
    catalog,
    agents,
    agentNames,
    workspaces,
    graph,
    issues,
    issuesOf: (id) => issues.filter((i) => i.nodeId === id),
    edgeIssues: (id) => issues.filter((i) => i.edgeId === id),
    names,
    refOptions: (id) => referenceOptions(graph, id, upstreamOf(graph, id), catalog, agentNames),
    summaryOf: (n: AutomationNode) => stepSummary(n, catalog, agentNames, names.nameOf),
    selected,
    select: setSelected,
    openAdd: setAddSlot,
    change: (id, patch, k) => setGraph((g) => replaceNode(g, id, patch), k),
    remove,
    move: (id, dir) => setGraph((g) => moveStep(g, id, dir)),
    moveTo: (id, slot) => setGraph((g) => moveStepTo(g, id, slot)),
    connect: (s, p, t) => {
      const next = addConnection(graph, s, p, t);
      if (next === graph)
        toast({
          title: "That would go round in a circle",
          description: "Each step runs once, so connections only go forward.",
        });
      else setGraph(() => next);
    },
    okBefore: (id) => {
      const ins = graph.edges.filter((e) => e.target === id);
      const wait = addOptions(catalog).find((o) => o.type === "core.wait_approval");
      if (ins.length !== 1 || !wait) return;
      add({ edgeId: ins[0]!.id }, wait);
    },
    run: runNow.run,
    stepRun: (id) => runNow.run?.nodes.find((n) => n.nodeId === id),
    decide: (id, d) => void runNow.decide(id, d),
    full: graph.nodes.length >= catalog.limits.nodes,
  };

  // ---------- draft, leaving, shortcuts ----------

  useEffect(() => {
    const t = setTimeout(() => {
      if (dirty) writeDraft(key, { doc, baseUpdatedAt: automation?.updatedAt ?? null });
      else clearDraft(key);
    }, 350);
    return () => clearTimeout(t);
  }, [doc, dirty, key, automation?.updatedAt]);

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && !allowLeave.current && currentLocation.pathname !== nextLocation.pathname,
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        history.undo();
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        history.redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [history]);

  // ---------- ready-made: what changed from the original ----------

  const preview = useAutomationUpdatePreview(automation?.id ?? "", Boolean(automation?.source));
  const original = preview.data?.incoming;
  const diff = useMemo(() => (original ? differences(original, graph) : null), [original, graph]);
  // A newer plugin version differs from the copy without the owner having changed anything.
  const changedFromOriginal = diff
    ? anyDifference(diff) && (automation?.source?.edited !== false || dirty)
    : false;

  const takeUpdate = () => {
    if (!automation) return;
    applyUpdate.mutate(
      { id: automation.id, force: automation.source?.edited === true },
      {
        onSuccess: (a) => {
          const next = docOf(a);
          setAutomation(a);
          setSaved(next);
          history.reset(next);
          clearDraft(key);
          void preview.refetch();
          toast({ title: "Updated to the plugin's new version", variant: "success" });
        },
        onError: (err) =>
          toast({
            title: "Couldn't update it",
            description: err instanceof ApiError ? err.message : "Try again in a moment.",
            variant: "danger",
          }),
      },
    );
  };

  // ---------- saving, on/off, running ----------

  const body = () => ({
    name: doc.name.trim() || "Untitled automation",
    description: doc.description,
    nodes: layout(graph).nodes,
    edges: graph.edges,
    dailyCapMicrousd: doc.dailyCapMicrousd,
  });

  const afterSave = (a: Automation, savedDoc: EditorDoc) => {
    setAutomation(a);
    setSaved(savedDoc);
    clearDraft(key);
  };

  /** Saves; resolves to the saved automation, or null when it was refused. */
  const save = async (extra: { enabled?: boolean } = {}): Promise<Automation | null> => {
    setSaving(true);
    const snapshot = { ...doc, name: doc.name.trim() || "Untitled automation" };
    try {
      if (!automation) {
        const made = await createAutomation.mutateAsync({ ...body(), enabled: false });
        clearDraft(key);
        clearDraft(draftKey(spaceId, made.id));
        allowLeave.current = true;
        toast({
          title: `Saved ${made.name}`,
          description: errors.length
            ? "Fix what is left before switching it on."
            : "Run it once to see it work, then switch it on.",
          variant: "success",
        });
        void navigate(`/automations/${made.id}/edit`, { replace: true });
        return made;
      }
      const updated = await updateAutomation.mutateAsync({
        id: automation.id,
        patch: { ...body(), ...extra },
      });
      afterSave(updated, snapshot);
      if (extra.enabled === undefined) toast({ title: "Saved", variant: "success" });
      return updated;
    } catch (err) {
      const refused = refusedIssues(err);
      if (refused) setOnRefused(refused);
      else
        toast({
          title: "Couldn't save",
          description:
            err instanceof ApiError ? err.message : "What you did is still here. Try again.",
          variant: "danger",
        });
      return null;
    } finally {
      setSaving(false);
    }
  };

  const setEnabled = async (on: boolean) => {
    if (!automation) return;
    if (on && errors.length > 0) {
      setOnRefused(errors);
      return;
    }
    if (dirty) {
      const r = await save({ enabled: on });
      if (r)
        toast({
          title: on ? "Saved and switched on" : "Saved and switched off",
          variant: "success",
        });
      return;
    }
    try {
      const updated = await updateAutomation.mutateAsync({
        id: automation.id,
        patch: { enabled: on },
      });
      setAutomation(updated);
      toast({ title: on ? `${updated.name} is on` : `${updated.name} is off`, variant: "success" });
    } catch (err) {
      const refused = refusedIssues(err);
      if (refused) setOnRefused(refused);
      else toast({ title: "Couldn't change that", variant: "danger" });
    }
  };

  const runIt = async () => {
    if (!automation) return;
    let id = automation.id;
    if (dirty) {
      const r = await save();
      if (!r) return;
      id = r.id;
    }
    const r = await runNow.start(id);
    if (!r && runNow.error)
      toast({ title: "Couldn't start it", description: runNow.error.message, variant: "danger" });
  };

  const removeAutomation = () => {
    if (!automation) return;
    deleteAutomation.mutate(automation.id, {
      onSuccess: () => {
        clearDraft(key);
        allowLeave.current = true;
        toast({ title: `Deleted ${automation.name}` });
        void navigate("/automations", { replace: true });
      },
      onError: () =>
        toast({
          title: "Couldn't delete it",
          description: "Try again in a moment.",
          variant: "danger",
        }),
    });
  };

  // ---------- screen ----------

  const enabled = automation?.enabled === true;
  const title = automation ? `Edit ${automation.name}` : "New automation";
  const runnable = errors.length === 0 && !checking;

  const strip = (
    <div className="aed-strip">
      <Input
        className="aed-strip__name"
        aria-label="Automation name"
        placeholder="Name it"
        value={doc.name}
        onChange={(e) => setDoc({ name: e.target.value, nameTouched: true }, "name")}
      />
      <div className="aed-strip__tools">
        {automation ? (
          <Switch checked={enabled} onCheckedChange={(on) => void setEnabled(on)} label="On" />
        ) : (
          <Badge>Not saved yet</Badge>
        )}
        {changedFromOriginal ? (
          <Button variant="ghost" size="sm" onClick={() => setSettingsOpen(true)}>
            <Badge variant="accent">Changed by you</Badge>
          </Button>
        ) : null}
        <IconButton
          icon={<Icon icon={ArrowUUpLeftIcon} />}
          aria-label="Undo last change"
          disabled={!history.canUndo}
          onClick={history.undo}
        />
        <IconButton
          icon={<Icon icon={ArrowUUpRightIcon} />}
          aria-label="Redo"
          disabled={!history.canRedo}
          onClick={history.redo}
        />
        {!phone ? (
          <SegmentedControl
            aria-label="Show as"
            size="sm"
            value={view}
            onValueChange={(v) => {
              setViewPref(v as View);
              try {
                window.localStorage.setItem(VIEW_KEY, v);
              } catch {
                /* only a preference */
              }
            }}
            options={[
              { value: "flow", label: "Flow" },
              { value: "list", label: "List" },
            ]}
          />
        ) : null}
        <IconButton
          icon={<Icon icon={SlidersHorizontalIcon} />}
          aria-label="Settings"
          onClick={() => setSettingsOpen(true)}
        />
      </div>
    </div>
  );

  const status =
    checking && issues.length === 0 ? (
      <span className="aed-muted">Checking…</span>
    ) : errors.length > 0 ? (
      <IssuesButton
        issues={issues}
        label={errors.length === 1 ? "1 thing to fix" : `${errors.length} things to fix`}
        onPick={setSelected}
        names={names}
      />
    ) : warnings.length > 0 ? (
      <IssuesButton
        issues={issues}
        label={warnings.length === 1 ? "Ready · 1 tip" : `Ready · ${warnings.length} tips`}
        onPick={setSelected}
        names={names}
        quiet
      />
    ) : (
      <span className="aed-ready">Ready to switch on</span>
    );

  const footer = (
    <div className="aed-footer">
      <div className="aed-footer__status" aria-live="polite">
        {status}
        {errors.length > 0 ? (
          <span className="aed-muted aed-footer__rule">
            {enabled
              ? "It's on, so fix these before saving."
              : "You can save now. It switches on once these are fixed."}
          </span>
        ) : null}
      </div>
      {automation ? (
        <Button
          variant="secondary"
          leadingIcon={<Icon icon={PlayIcon} weight="fill" />}
          disabled={!runnable || runNow.running || runNow.starting}
          loading={runNow.starting}
          onClick={() => void runIt()}
          title={runnable ? undefined : "Fix what is left first"}
        >
          {dirty ? "Save and run now" : "Run it now"}
        </Button>
      ) : null}
      <Button
        variant="primary"
        loading={saving}
        disabled={automation !== null && !dirty}
        onClick={() => void save()}
      >
        Save
      </Button>
    </div>
  );

  const panel = selected ? <StepPanel id={selected} onClose={() => setSelected(null)} /> : null;

  return (
    <EditorContext.Provider value={api}>
      <PageScaffold
        title={title}
        back={automation ? `/automations/${automation.id}` : "/automations"}
        width="full"
        padded={false}
        footer={footer}
      >
        <div className="aed" data-view={view}>
          {strip}
          {restored ? (
            <Banner
              tone="info"
              title="Picked up where you left off"
              onDismiss={() => setRestored(false)}
              action={
                <Button
                  size="sm"
                  onClick={() => {
                    clearDraft(key);
                    setRestored(false);
                    if (saved) history.reset(saved);
                    else onStartOver?.();
                  }}
                >
                  Start over
                </Button>
              }
            >
              Your unsaved work was kept on this device.
            </Banner>
          ) : null}
          {runNow.run ? <RunBar runNow={runNow} automationId={automation?.id ?? ""} /> : null}
          <SidePanelLayout panel={panel} className="aed-stage">
            {view === "flow" ? (
              <div className="aed-canvas">
                <Flow />
              </div>
            ) : (
              <div className="aed-scroll polvo-scroll">
                <FlowList />
              </div>
            )}
          </SidePanelLayout>
        </div>
      </PageScaffold>

      <AddStepSheet
        open={addSlot !== null}
        onClose={() => setAddSlot(null)}
        onPick={(o) => addSlot && add(addSlot, o)}
      />
      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        doc={doc}
        onDoc={setDoc}
        automation={automation}
        preview={preview.data}
        diff={diff}
        onRestore={() => {
          if (!original) return;
          setGraph(() => ({ nodes: original.nodes, edges: original.edges }));
          toast({
            title: "Back to the original steps",
            action: { label: "Undo", onClick: history.undo },
          });
        }}
        onTakeUpdate={takeUpdate}
        takingUpdate={applyUpdate.isPending}
        onDelete={() => {
          setSettingsOpen(false);
          setConfirmDelete(true);
        }}
      />
      <Dialog
        open={onRefused !== null}
        onClose={() => setOnRefused(null)}
        size="sm"
        title="It can't switch on yet"
        description={
          enabled
            ? "It's on, so it can only be saved without problems. Fix these, or switch it off to save as it is."
            : "Fix these first. Saving still works: your work is kept, switched off."
        }
        footer={
          <>
            {enabled ? (
              <Button
                onClick={() => {
                  setOnRefused(null);
                  void save({ enabled: false });
                }}
              >
                Switch off and save
              </Button>
            ) : null}
            <Button
              variant="primary"
              onClick={() => {
                const first = onRefused?.find((i) => i.nodeId);
                setOnRefused(null);
                if (first?.nodeId) setSelected(first.nodeId);
              }}
            >
              Show me
            </Button>
          </>
        }
      >
        <ul className="aed-issues polvo-scroll">
          {(onRefused ?? []).map((i, n) => (
            <li key={n}>{issueText(i, { names })}</li>
          ))}
        </ul>
      </Dialog>
      {automation ? (
        <ConfirmDialog
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          onConfirm={removeAutomation}
          loading={deleteAutomation.isPending}
          title={`Delete ${automation.name}?`}
          description="It stops for good and its past runs go with it. This can't be undone."
          confirmLabel={`Delete ${automation.name}`}
          irreversible
        />
      ) : null}
      <LeaveDialog
        open={blocker.state === "blocked"}
        description={
          automation
            ? "Your changes are kept as a draft on this device. They come back the next time you edit it."
            : "It is kept as a draft on this device. It will be here when you come back to New automation."
        }
        onStay={() => blocker.reset?.()}
        onLeave={() => {
          writeDraft(key, { doc, baseUpdatedAt: automation?.updatedAt ?? null });
          blocker.proceed?.();
        }}
        onDiscard={() => {
          clearDraft(key);
          allowLeave.current = true;
          blocker.proceed?.();
        }}
      />
    </EditorContext.Provider>
  );
}

const docOf = (a: Automation): EditorDoc => ({
  name: a.name,
  nameTouched: true,
  description: a.description,
  dailyCapMicrousd: a.dailyCapMicrousd ?? null,
  graph: { nodes: a.nodes, edges: a.edges },
});

/** A name that follows the first agent step until the owner types one. */
function nameFor(g: Graph, agents: { id: string; name: string }[]): string {
  const ask = g.nodes.find((n) => n.type === "core.prompt_agent");
  if (!ask) return "";
  return suggestName(
    {
      trigger: { type: "", config: {} },
      agentId: typeof ask.config.agentId === "string" ? ask.config.agentId : "",
      prompt: typeof ask.config.prompt === "string" ? ask.config.prompt : "",
      tellMe: false,
    },
    agents,
  );
}

function IssuesButton({
  issues,
  label,
  onPick,
  names,
  quiet,
}: {
  issues: GraphIssue[];
  label: string;
  onPick: (id: string) => void;
  names: RefNames;
  quiet?: boolean;
}) {
  return (
    <Popover
      aria-label="What is left"
      placement="top-start"
      className="aed-issues-pop"
      trigger={({ ref, ...p }) => (
        <Button
          ref={ref}
          {...p}
          variant="ghost"
          size="sm"
          leadingIcon={quiet ? undefined : <Icon icon={WarningCircleIcon} />}
          className={quiet ? undefined : "aed-footer__problems"}
        >
          {label}
        </Button>
      )}
    >
      {({ close }) => (
        <ul className="aed-issues polvo-scroll">
          {issues.map((i, n) => (
            <li key={n} data-severity={i.severity}>
              {i.nodeId || i.edgeId ? (
                <Button
                  variant="ghost"
                  className="aed-issues__item"
                  onClick={() => {
                    close();
                    if (i.nodeId) onPick(i.nodeId);
                  }}
                >
                  {issueText(i, { names })}
                </Button>
              ) : (
                <p>{issueText(i, { names })}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}

function RunBar({
  runNow,
  automationId,
}: {
  runNow: ReturnType<typeof useRunNow>;
  automationId: string;
}) {
  const run = runNow.run!;
  const done = run.nodes.filter((n) => n.status === "succeeded" || n.status === "skipped").length;
  const waiting = run.nodes.some((n) => n.status === "waiting" && n.waitingFor === "approval");
  const words =
    run.status === "succeeded"
      ? run.partial
        ? "It finished, but a step that was allowed to fail did. Tap it to see why."
        : "It worked. Tap a step to see what it made."
      : run.status === "failed"
        ? "It stopped at a step that didn't work. Tap it to see why."
        : run.status === "canceled"
          ? "You stopped it."
          : waiting
            ? "Waiting for your OK."
            : `Running… ${done} of ${run.nodes.length} steps done.`;
  return (
    <div className="aed-runbar" data-status={run.status} role="status" aria-live="polite">
      <span className="aed-runbar__words">{words}</span>
      {runNow.running ? (
        <Button
          size="sm"
          variant="ghost"
          leadingIcon={<Icon icon={StopIcon} weight="fill" />}
          onClick={() => void runNow.stop()}
        >
          Stop
        </Button>
      ) : null}
      <Link className="aed-link-text polvo-link" to={`/automations/${automationId}/runs/${run.id}`}>
        See the whole run
      </Link>
      {!runNow.running ? (
        <Button size="sm" variant="ghost" onClick={runNow.clear}>
          Hide
        </Button>
      ) : null}
    </div>
  );
}
