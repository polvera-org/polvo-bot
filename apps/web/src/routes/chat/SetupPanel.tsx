import { ArrowsClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowsClockwise";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { GitBranchIcon } from "@phosphor-icons/react/dist/csr/GitBranch";
import type { ThreadSettingsInput, ThreadWorkspaceDto } from "@polvo/shared";
import { Button, Checkbox, Icon, Input, SegmentedControl, SkeletonList, useToast } from "@polvo/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";

import {
  ApiError,
  BRANCH_LIST_LIMIT,
  errorMessage,
  useHarnesses,
  useInvalidateSpace,
  useRefreshWorkspaceBranches,
  useWorkspaceBranches,
  useWorkspaces,
  type Workspace,
} from "../../api";
import { syncSession } from "../../api/chat";
import { usePaneActive } from "../../layout/panes/paneContext";
import { syncWords } from "./FolderSync";
import {
  continueWords,
  draftOf,
  isDirty,
  markStart,
  maxFoldersOf,
  modelWords,
  pickBody,
  setBase,
  setHarness,
  switchesOf,
  toggleFolder,
  type SetupDraft,
} from "./setup";

/** The panel's name: the two questions it answers. */
export const SETUP_TITLE = "Thinks with, works in";
/** What the calm step says under where the agent continues. */
export const HANDOVER_NOTE =
  "We'll carry the conversation over as a summary, so some detail may not make it.";

type ChatFolder = ThreadWorkspaceDto["folders"][number];

/** "Ori will continue on Codex · Auto, in docs-site." */
export function handoverTitle(agentName: string, where: string): string {
  return `${agentName} will continue ${where}.`;
}

/** How long the branch filter waits after the last key before it asks the server. */
export const BRANCH_FILTER_MS = 250;

/**
 * A folder's base branch, as a small list under its row: the folder's branches, newest first, and
 * a filter above them that finds any branch by the start of its name (the list holds only the
 * newest). Opening it fetches the folder once, so a branch pushed since shows too. Inline rather
 * than a menu, so it stays inside the popover and the phone's sheet.
 */
function BaseList({
  workspaceId,
  current,
  onPick,
}: {
  workspaceId: string;
  current: string | null;
  onPick: (branch: string) => void;
}) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(text.trim()), BRANCH_FILTER_MS);
    return () => window.clearTimeout(timer);
  }, [text]);
  const branches = useWorkspaceBranches(workspaceId, true, q);
  const { mutate: refresh } = useRefreshWorkspaceBranches(workspaceId);
  // Once per opening. A failed fetch is the server's to log: the list stays the mirror's.
  const refreshed = useRef(false);
  useEffect(() => {
    if (refreshed.current) return;
    refreshed.current = true;
    refresh();
  }, [refresh]);

  const find = (
    <div className="setup-base__find">
      <Input
        aria-label="Find a branch"
        placeholder="Find a branch"
        value={text}
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="none"
        onChange={(e) => setText(e.target.value)}
      />
    </div>
  );
  if (branches.isPending)
    return (
      <>
        {find}
        <SkeletonList label="Loading the branches" rows={2} />
      </>
    );
  if (branches.isError)
    return (
      <>
        {find}
        <p className="setup-base__note">
          {errorMessage(branches.error, "Couldn't read the branches. Try again.")}
        </p>
      </>
    );
  const items = branches.data.items;
  if (items.length === 0)
    return (
      <>
        {find}
        <p className="setup-base__note">
          {q ? `No branch starts with “${q}”.` : "This folder has no branches yet."}
        </p>
      </>
    );
  return (
    <>
      {find}
      <div className="setup-base polvo-scroll" role="radiogroup" aria-label="Goes to">
        {items.map((b) => (
          <Button
            key={b.name}
            variant="ghost"
            size="sm"
            role="radio"
            aria-checked={b.name === current}
            className="setup-base__item"
            onClick={() => onPick(b.name)}
          >
            <span className="setup-ellipsis" title={b.name}>
              {b.name}
            </span>
            {b.name === branches.data.defaultBranch ? (
              <span className="setup-base__aside">default</span>
            ) : null}
          </Button>
        ))}
      </div>
      {items.length >= BRANCH_LIST_LIMIT ? (
        <p className="setup-base__note">
          {q
            ? `The ${BRANCH_LIST_LIMIT} newest that start with “${q}”. Type more of the name for another.`
            : `The ${BRANCH_LIST_LIMIT} newest branches. Type the start of a name for another.`}
        </p>
      ) : null}
    </>
  );
}

/** One folder of the space: a checkbox, and for a ticked git folder its branch and base. */
function FolderRow({
  workspace: w,
  chat,
  on,
  start,
  showStart,
  base,
  full,
  syncing,
  canSync,
  busy,
  onToggle,
  onStart,
  onBase,
  onSync,
}: {
  workspace: Workspace;
  /** The folder as the chat has it now; undefined when it is not one of the chat's folders. */
  chat: ChatFolder | undefined;
  on: boolean;
  start: boolean;
  /** Two or more folders ticked: one says "Starts here", the others offer it. */
  showStart: boolean;
  /** The draft's effective base. */
  base: string;
  /** The pick is at the cap: an unticked folder cannot be added. */
  full: boolean;
  syncing: boolean;
  canSync: boolean;
  /** A run is going: Sync says why it waits. */
  busy: boolean;
  onToggle: () => void;
  onStart: () => void;
  onBase: (branch: string) => void;
  onSync: () => void;
}) {
  const [picking, setPicking] = useState(false);
  // A folder the chat does not have yet: whether it is git is learnt from its branches.
  const probe = useWorkspaceBranches(w.id, on && chat === undefined);
  const notGit =
    probe.error instanceof ApiError &&
    (probe.error.details as { reason?: string } | undefined)?.reason === "not_git";
  const plain = chat ? chat.kind === "plain" : notGit;
  const branch = chat?.branch ?? null;
  const applied = chat?.baseBranch ?? null;
  // The count is against the base the chat has now: another base is measured after Apply.
  // Null: the server could not measure it, so nothing is said.
  const behind = base === applied ? (chat?.behind ?? null) : null;
  let state: ReactNode = null;
  if (!branch)
    state = (
      <span className="setup-folder__state setup-ellipsis" title={`Starts from the latest ${base}`}>
        Starts from the latest {base}
      </span>
    );
  else if (behind !== null && behind > 0)
    state = (
      <span className="setup-folder__state">
        {behind} behind
        <Button
          size="sm"
          leadingIcon={<Icon icon={ArrowsClockwiseIcon} />}
          loading={syncing}
          disabled={!canSync}
          title={busy ? "Wait until the agent is done." : undefined}
          aria-label={`Fetch and sync ${w.name}`}
          onClick={onSync}
        >
          Sync
        </Button>
      </span>
    );
  else if (behind === 0) state = <span className="setup-folder__state">Up to date</span>;
  return (
    <li className="setup-folder" data-on={on} data-testid="setup-folder">
      <div className="setup-folder__head">
        <Checkbox
          className="setup-folder__pick"
          checked={on}
          disabled={!on && full}
          onChange={onToggle}
          label={
            <span className="setup-folder__name">
              {w.name}
              {plain ? <span className="setup-folder__aside">Not a git folder</span> : null}
            </span>
          }
        />
        {on && showStart ? (
          start ? (
            <span className="setup-folder__here">Starts here</span>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="setup-folder__mark"
              aria-label={`Start in ${w.name}`}
              onClick={onStart}
            >
              Start here
            </Button>
          )
        ) : null}
      </div>
      {on && !plain ? (
        <>
          <div className="setup-folder__git">
            <span className="setup-folder__branch">
              <Icon icon={GitBranchIcon} size={14} />
              <span className="setup-folder__branch-name" title={branch ?? undefined}>
                {branch ?? "new branch"}
              </span> →
            </span>
            <Button
              size="sm"
              className="setup-folder__target"
              aria-expanded={picking}
              aria-label={`${w.name} goes to ${base}. Change`}
              trailingIcon={<Icon icon={CaretDownIcon} size={12} />}
              onClick={() => setPicking((v) => !v)}
            >
              <span className="setup-ellipsis" title={base}>
                {base}
              </span>
            </Button>
            {state}
          </div>
          {picking ? (
            <BaseList
              workspaceId={w.id}
              current={base}
              onPick={(b) => {
                setPicking(false);
                onBase(b);
              }}
            />
          ) : null}
        </>
      ) : null}
    </li>
  );
}

/**
 * The composer's setup panel: what the next message thinks with (a program, then a model, Auto
 * first) and where it works (every folder of the space, ticked or not, the start folder marked).
 * Changes are staged; Apply sends them. Another program or another start folder hands the
 * conversation over as a summary, so Apply first says so, calmly, in the footer (Switch, Cancel);
 * everything else applies at once. The popover or sheet around it is the line's (`StatusLine`).
 */
export function SetupPanel({
  ws,
  agentName,
  started,
  sessionId,
  busy,
  onApply,
  onClose,
  frame,
}: {
  ws: ThreadWorkspaceDto;
  agentName: string;
  /** Something was said in this conversation: a switch hands it over. */
  started: boolean;
  /** The conversation's session, for Sync. Null before the first message. */
  sessionId: string | null;
  /** A run is going: Sync waits. */
  busy: boolean;
  /** Send the change; `done` is what the toast says once it is applied. */
  onApply: (body: ThreadSettingsInput, done: string) => void;
  onClose: () => void;
  /** Lays the body and the footer out: under each other in the popover, the sheet's own slots on a phone. */
  frame: (body: ReactNode, foot: ReactNode) => ReactNode;
}) {
  const harnesses = useHarnesses();
  const workspaces = useWorkspaces();
  const applied = useMemo(() => draftOf(ws), [ws]);
  const [draft, setDraft] = useState<SetupDraft>(applied);
  const [confirming, setConfirming] = useState(false);
  // The chat can be on the page more than once (one per pane): no fixed ids.
  const thinksId = useId();
  const worksId = useId();
  const { toast } = useToast();
  const invalidate = useInvalidateSpace();
  const sync = useMutation({
    mutationFn: (f: { id: string; name: string }) => syncSession(sessionId!, f.id),
    onSuccess: (r, f) => {
      void invalidate("threads");
      void invalidate("sessions", sessionId ?? "", "freshness");
      const words = syncWords(f.name, r);
      toast({
        title: words.title,
        ...(words.description ? { description: words.description } : {}),
        variant: words.ok ? "success" : "info",
      });
    },
    onError: (err) =>
      toast({ title: errorMessage(err, "Couldn't sync. Try again."), variant: "danger" }),
  });

  // Escape on the calm step goes back to the choices, before the popover or sheet hears it. Only
  // from the active pane: the window's keys belong to it.
  const active = usePaneActive();
  useEffect(() => {
    if (!confirming || !active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      setConfirming(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [confirming, active]);

  const list = workspaces.data ?? [];
  const order = list.map((w) => w.id);
  const dirty = isDirty(applied, draft);
  const sw = switchesOf(applied, draft, started);
  const byId = (id: string) => list.find((w) => w.id === id) ?? null;
  const program = modelWords(harnesses.data, draft.harness, draft.model).full;
  const startName = draft.folders[0] ? (byId(draft.folders[0].workspaceId)?.name ?? null) : null;
  const where = continueWords({
    program: sw.program ? program : null,
    start: sw.start ? startName : null,
  });
  const max = maxFoldersOf(ws, harnesses.data, draft.harness);
  const full = draft.folders.length >= max;

  const apply = () => {
    const done = sw.program || sw.start ? `${agentName} continues ${where}` : "Applies from your next message";
    onApply(pickBody(applied, draft), done);
    onClose();
  };

  const harness = (harnesses.data ?? []).find((h) => h.id === draft.harness);
  const note = confirming ? (
    <>
      <b>{handoverTitle(agentName, where)}</b>
      {HANDOVER_NOTE}
    </>
  ) : draft.folders.length === 0 ? (
    "No folder: just chat. Nothing to keep or discard."
  ) : dirty ? (
    "Applies from your next message."
  ) : null;

  const foot = (
    <div className="setup-panel__foot" data-testid="setup-foot">
      {note ? <p className="setup-panel__note">{note}</p> : null}
      {confirming ? (
        <>
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={apply}>
            Switch
          </Button>
        </>
      ) : dirty ? (
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => (sw.program || sw.start ? setConfirming(true) : apply())}
          >
            Apply
          </Button>
        </>
      ) : (
        <Button onClick={onClose}>Done</Button>
      )}
    </div>
  );
  const body = (
      <div className="setup-panel__body polvo-scroll" inert={confirming}>
        <section className="setup-panel__section" aria-labelledby={thinksId}>
          <h3 className="setup-panel__heading" id={thinksId}>
            Thinks with
          </h3>
          {harnesses.isPending ? (
            <SkeletonList label="Loading" rows={2} />
          ) : (harnesses.data ?? []).length === 0 ? (
            <p className="setup-panel__empty">
              No program is switched on in this space.{" "}
              <Link to="/settings/ai" onClick={onClose}>
                Connect one in Settings, AI connection
              </Link>
              .
            </p>
          ) : (
            <>
              <SegmentedControl
                className="setup-panel__programs"
                wrap
                aria-label="Program"
                options={(harnesses.data ?? []).map((h) => ({ value: h.id, label: h.name }))}
                value={draft.harness ?? ""}
                onValueChange={(id) =>
                  setDraft((d) => setHarness(d, applied, id, maxFoldersOf(ws, harnesses.data, id)))
                }
              />
              {harness ? (
                <div className="setup-panel__models" role="radiogroup" aria-label="Model">
                  {[{ id: null, name: "Auto" }, ...harness.models].map((m) => {
                    const on = draft.model === m.id;
                    return (
                      <Button
                        key={m.id ?? "auto"}
                        size="sm"
                        variant={on ? "primary" : "secondary"}
                        role="radio"
                        aria-checked={on}
                        className="setup-panel__model"
                        onClick={() => setDraft((d) => ({ ...d, model: m.id }))}
                      >
                        {m.name}
                      </Button>
                    );
                  })}
                </div>
              ) : null}
            </>
          )}
        </section>
        <section className="setup-panel__section" aria-labelledby={worksId}>
          <h3 className="setup-panel__heading" id={worksId}>
            Works in{" "}
            <span className="setup-panel__count">
              {draft.folders.length} of {list.length}
            </span>
          </h3>
          {workspaces.isPending ? (
            <SkeletonList label="Loading" rows={3} />
          ) : (
            <ul className="setup-panel__folders" role="list">
              {list.map((w) => {
                const i = draft.folders.findIndex((f) => f.workspaceId === w.id);
                const picked = draft.folders[i];
                const chat = ws.folders.find((f) => f.workspaceId === w.id);
                const defaultBase = chat?.defaultBaseBranch ?? w.defaultBranch;
                return (
                  <FolderRow
                    key={w.id}
                    workspace={w}
                    chat={chat}
                    on={i >= 0}
                    start={i === 0}
                    showStart={draft.folders.length > 1}
                    base={picked?.baseBranch ?? defaultBase}
                    full={full}
                    syncing={sync.isPending && sync.variables?.id === w.id}
                    canSync={!busy && !sync.isPending && sessionId !== null}
                    busy={busy}
                    onToggle={() => setDraft((d) => toggleFolder(d, w.id, order, max))}
                    onStart={() => setDraft((d) => markStart(d, w.id))}
                    onBase={(b) => setDraft((d) => setBase(d, w.id, b, defaultBase))}
                    onSync={() => sync.mutate({ id: w.id, name: w.name })}
                  />
                );
              })}
            </ul>
          )}
          {draft.folders.length > max ? (
            // Picked earlier, for another program: kept, but this one is not given them.
            <p className="setup-panel__empty" data-testid="setup-unused">
              {max === 1
                ? `This program works in one folder at a time: only ${startName ?? "the start folder"} is in its runs.`
                : `This program takes up to ${max} folders: the others stay picked but are not in its runs.`}
            </p>
          ) : full && max < list.length ? (
            <p className="setup-panel__empty">
              {max === 1
                ? "This program works in one folder at a time."
                : `Up to ${max} folders at a time.`}
            </p>
          ) : null}
          <Link className="polvo-link setup-panel__add" to="/settings/workspaces" onClick={onClose}>
            Add a folder in Settings
          </Link>
        </section>
      </div>
  );
  return frame(body, foot);
}
