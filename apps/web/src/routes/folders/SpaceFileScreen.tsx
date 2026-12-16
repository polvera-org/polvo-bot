import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { FileXIcon } from "@phosphor-icons/react/dist/csr/FileX";
import { FolderSimpleDashedIcon } from "@phosphor-icons/react/dist/csr/FolderSimpleDashed";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/csr/WarningCircle";
import type {
  SpaceFilesFileDto,
  SpaceFilesMemoryCut,
  SpaceFilesReadOnlyReason,
} from "@polvo/shared";
import {
  Banner,
  Button,
  ConfirmDialog,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  Textarea,
  useToast,
} from "@polvo/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Link, useLocation, useNavigate } from "react-router";

import { ApiError, errorMessage, reasonOf } from "../../api/client";
import { spaceKey } from "../../api/queryClient";
import { useSaveSpaceFile, useSpaceFile, useSpaceFrame, useSpaceRoots } from "../../api/spaceFiles";
import { LeaveGuard } from "../../components/LeaveGuard";
import { PageScaffold } from "../../components/PageScaffold";
import { usePaneActive } from "../../layout/panes/paneContext";
import { useIsPhone } from "../../lib/viewport";
import { useActiveSpaceId } from "../../state/activeSpace";
import { useActiveSpace } from "../../state/useActiveSpace";
import { fileIconOf } from "./fileKind";
import { CopyPathButton, FileHeader, Framed } from "./FileScreen";
import { DeleteSpacePathDialog } from "./DeleteSpacePathDialog";
import { FileViewer, ViewerNotice, ViewerSkeleton, type FramePreview } from "./FileViewer";
import { parseSpaceFileUrl } from "./spaceUrls";

import "./space-edit.css";

const backToFolders = (
  <Link className="polvo-link" to="/folders">
    Back to Folders
  </Link>
);

/**
 * Route `/folders/space/*`: one file of the space's own polvo files (shared knowledge or an
 * agent's memory). For the space's owner, an editable text file has Edit (a plain text editor,
 * Save, Cancel, Cmd/Ctrl+S, a guard on unsaved changes) and every file has Delete behind a
 * confirmation. The handle in the URL
 * is never shown: the header says the root's name.
 */
export function SpaceFileScreen() {
  const { pathname } = useLocation();
  const path = parseSpaceFileUrl(pathname);
  if (!path) {
    return (
      <PageScaffold title="File" back="/folders" width="full" padded={false}>
        <div className="file-screen">
          <ViewerNotice
            icon={FileXIcon}
            title="This isn't a file polvo can open."
            action={backToFolders}
          />
        </div>
      </PageScaffold>
    );
  }
  return <SpaceFilePane path={path} />;
}

/**
 * One of the space's own files, by its path (`<handle>/<path>`): what the route renders, and what a
 * pane host renders for a space file. Keyed so a new file starts afresh.
 */
export function SpaceFilePane({ path }: { path: string }) {
  return <SpaceFile key={path} path={path} />;
}

/** What the editor holds: the text and version it started from, and the owner's draft. */
interface Edit {
  base: string;
  version: string;
  draft: string;
}

/**
 * Only "the file changed since you opened it" (409 `conflict`) is a conflict. Every other refusal
 * (409 `unwritable`, 400 `redacted`/`binary`/`too_large`/..., 403 for a member) shows the server's
 * message as a failed save.
 */
const isConflict = (err: unknown) =>
  err instanceof ApiError && err.status === 409 && reasonOf(err) === "conflict";

/**
 * Editing one space file: the draft, Save (with the version the edit started from), a refused
 * save as a conflict, Cmd/Ctrl+S, focus on open, and the browser's own prompt on a tab close
 * while the text is unsaved.
 */
function useSpaceFileEdit(path: string, name: string) {
  const save = useSaveSpaceFile();
  const { toast } = useToast();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [conflict, setConflict] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  const editing = edit !== null;
  const dirty = edit !== null && edit.draft !== edit.base;
  const canSave = dirty && !save.isPending && !conflict;

  const start = (file: SpaceFilesFileDto) => {
    if (!file.editable || file.version === null || file.content.kind !== "text") return;
    save.reset();
    setConflict(false);
    setEdit({ base: file.content.text, version: file.version, draft: file.content.text });
  };
  const stop = () => {
    save.reset();
    setConflict(false);
    setEdit(null);
  };
  const setDraft = (draft: string) => setEdit((e) => (e ? { ...e, draft } : e));

  const submit = () => {
    if (!edit || !canSave) return;
    save.mutate(
      { path, text: edit.draft, version: edit.version },
      {
        onSuccess: () => {
          stop();
          toast({ title: `${name} saved`, variant: "success" });
        },
        onError: (err) => {
          if (isConflict(err)) setConflict(true);
        },
      },
    );
  };

  // the editor takes the focus when it opens
  useEffect(() => {
    if (editing) box.current?.focus();
  }, [editing]);

  // Cmd/Ctrl+S saves anywhere on the screen while editing (never the browser's own Save page);
  // from the active pane only, as the window's keys belong to it
  const active = usePaneActive();
  const submitRef = useRef(submit);
  useEffect(() => {
    submitRef.current = submit;
  });
  useEffect(() => {
    if (!editing || !active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        submitRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, active]);

  // unsaved text: closing or reloading the browser tab asks first, with the browser's own prompt
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Older browsers show the prompt only for a set returnValue.
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);

  return { box, ed: { edit, dirty, canSave, conflict, save, start, stop, setDraft, submit } };
}

type SpaceFileEdit = ReturnType<typeof useSpaceFileEdit>["ed"];

/** The file could not be read: its folder or the file is gone, or the read failed. */
function ReadFailure({
  error,
  knownRoot,
  retry,
}: {
  error: unknown;
  knownRoot: boolean;
  retry: () => void;
}) {
  const gone = error instanceof ApiError && error.status === 404;
  if (gone && !knownRoot) {
    return (
      <ViewerNotice
        icon={FolderSimpleDashedIcon}
        title="This folder isn't here any more."
        description="It was removed from this space."
        action={backToFolders}
      />
    );
  }
  if (gone) {
    return (
      <ViewerNotice
        icon={FileXIcon}
        title="This file isn't here any more."
        description="It was moved, renamed or deleted."
        action={backToFolders}
      />
    );
  }
  return (
    <div className="file-screen__banner">
      <Banner
        tone="danger"
        icon={<Icon icon={WarningCircleIcon} />}
        title="Couldn't open this file."
        action={
          <Button size="sm" onClick={retry}>
            Try again
          </Button>
        }
      >
        {errorMessage(error, "Something went wrong reading this file.")}
      </Banner>
    </div>
  );
}

/** Why a file is not editable, as the API says it (`readOnlyReason`), in the owner's words. */
const READ_ONLY_NOTES: Record<SpaceFilesReadOnlyReason, string> = {
  redacted:
    "Editing is off: some values in this file are hidden here, and saving would write the marks over them.",
  encoding:
    "Editing is off: this file is not plain UTF-8 text, and saving here could change characters it holds.",
  line_endings:
    "Editing is off: this file has Windows line endings, and saving here would change every line.",
  binary: "Read only: this file is not text.",
  too_large: "Read only: this file is too large to edit here.",
};

/** The line under the path: editing, why editing is off, or read only. Nothing when editable. */
function metaOf(file: SpaceFilesFileDto, editing: boolean, phone: boolean) {
  if (editing) return <span>{phone ? "Editing." : "Editing. Cmd+S or Ctrl+S saves."}</span>;
  if (file.editable) return null;
  const note = file.readOnlyReason ? READ_ONLY_NOTES[file.readOnlyReason] : null;
  return note ? <span className="space-edit__note">{note}</span> : <span>Read only</span>;
}

const lines = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "line" : "lines"}`;

/**
 * An agent's `MEMORY.md` past what loads into a conversation (`memoryCut`): how much reaches the
 * agent and how much is cut off. Nothing for any other file.
 */
function MemoryCutBanner({ cut }: { cut: SpaceFilesMemoryCut | undefined }) {
  if (!cut) return null;
  const head =
    cut.by === "lines"
      ? `the first ${lines(cut.maxLines)}`
      : `the first ${Math.round(cut.maxBytes / 1024)} KB (${lines(cut.loadedLines)})`;
  const rest =
    cut.totalLines === null
      ? "the rest is cut off"
      : `the remaining ${lines(cut.totalLines - cut.loadedLines)} ${cut.totalLines - cut.loadedLines === 1 ? "is" : "are"} cut off`;
  return (
    <div className="file-screen__banner">
      <Banner tone="warning" title="This file is longer than what your agent loads.">
        Only {head} reach the agent at the start of a conversation; {rest}. Move detail into other
        files or the daily log.
      </Banner>
    </div>
  );
}

/** The plain text editor, under a conflict or a failed save when there is one. */
function EditPane({
  ed,
  box,
  name,
  onReload,
}: {
  ed: SpaceFileEdit;
  box: RefObject<HTMLTextAreaElement | null>;
  name: string;
  onReload: () => void;
}) {
  return (
    <div className="space-edit">
      {ed.conflict ? (
        <Banner
          tone="warning"
          title="This file changed since you opened it."
          action={
            <Button size="sm" onClick={onReload}>
              Reload
            </Button>
          }
        >
          Your edit was not saved, so nothing was overwritten. Copy your text below if you want to
          keep it, then reload to see the file as it is now.
        </Banner>
      ) : ed.save.isError ? (
        <Banner tone="danger" title={`Couldn't save ${name}.`}>
          {errorMessage(ed.save.error, "Something went wrong. Try again.")}
        </Banner>
      ) : null}
      <Textarea
        ref={box}
        aria-label={`Text of ${name}`}
        className="space-edit__text polvo-scroll"
        value={ed.edit?.draft ?? ""}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => ed.setDraft(e.target.value)}
      />
    </div>
  );
}

/**
 * The bar's actions. Reading: Edit (an editable file), Refresh, Copy path and a menu with Delete;
 * a phone's bar keeps room for the name, so Edit is its icon and Refresh moves to the menu.
 * Editing: Cancel and Save. A member (not the space's owner) gets neither Edit nor Delete.
 */
function BarActions({
  ed,
  file,
  canChange,
  phone,
  copy,
  onCancel,
  onRefresh,
  onDelete,
}: {
  ed: SpaceFileEdit;
  file: SpaceFilesFileDto | undefined;
  canChange: boolean;
  phone: boolean;
  copy: string;
  onCancel: () => void;
  onRefresh: () => void;
  onDelete: () => void;
}) {
  if (ed.edit) {
    return (
      <>
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={ed.save.isPending}>
          Cancel
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={ed.submit}
          disabled={!ed.canSave}
          loading={ed.save.isPending}
        >
          Save
        </Button>
      </>
    );
  }
  const editIcon = <Icon icon={PencilSimpleIcon} />;
  const edit =
    !canChange || !file?.editable ? null : phone ? (
      <IconButton aria-label="Edit" icon={editIcon} onClick={() => ed.start(file)} />
    ) : (
      <Button size="sm" leadingIcon={editIcon} onClick={() => ed.start(file)}>
        Edit
      </Button>
    );
  const refresh = <Icon icon={ArrowClockwiseIcon} />;
  const del = canChange && file !== undefined;
  return (
    <>
      {edit}
      {phone ? null : <IconButton aria-label="Refresh" icon={refresh} onClick={onRefresh} />}
      <CopyPathButton text={copy} />
      {del || phone ? (
        <Menu
          aria-label="File actions"
          trigger={(p) => (
            <IconButton {...p} icon={<Icon icon={DotsThreeIcon} />} aria-label="More actions" />
          )}
        >
          {phone ? (
            <MenuItem icon={refresh} onSelect={onRefresh}>
              Refresh
            </MenuItem>
          ) : null}
          {del ? (
            <MenuItem danger icon={<Icon icon={TrashIcon} />} onSelect={onDelete}>
              Delete file…
            </MenuItem>
          ) : null}
        </Menu>
      ) : null}
    </>
  );
}

/** "Discard your changes?" on Cancel, "Reload and lose your edit?" on a conflict's Reload. */
function DiscardDialog({
  asking,
  name,
  onStay,
  onDiscard,
}: {
  asking: "cancel" | "reload" | null;
  name: string;
  onStay: () => void;
  onDiscard: () => void;
}) {
  const reload = asking === "reload";
  return (
    <ConfirmDialog
      open={asking !== null}
      onClose={onStay}
      title={reload ? "Reload and lose your edit?" : "Discard your changes?"}
      description={
        reload
          ? "The file will show as it is now. The text you typed will be gone."
          : `What you changed in ${name} will be lost.`
      }
      confirmLabel={reload ? "Discard and reload" : "Discard changes"}
      cancelLabel="Keep editing"
      onConfirm={onDiscard}
    />
  );
}

function SpaceFile({ path }: { path: string }) {
  // Up: on a phone the space's folder list (no sidebar beside the file); wide, the sidebar's root.
  const phone = useIsPhone();
  const up = phone ? "/folders/space" : "/folders";
  const handle = path.split("/")[0] ?? "";
  // the folder-relative path: what Copy path puts on the clipboard, never the handle
  const rest = path.slice(handle.length + 1);
  const parts = rest.split("/");
  const name = parts[parts.length - 1] ?? rest;
  const read = useSpaceFile(path);
  const roots = useSpaceRoots();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();
  const spaceId = useActiveSpaceId();
  const space = useActiveSpace().space;
  const spaceName = space?.name || "This space";
  // A member never may; an unknown role shows the actions and the server answers.
  const canChange = space?.role !== "member";
  const refresh = () => void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "spaceFiles") });

  const { ed, box } = useSpaceFileEdit(path, name);
  const [asking, setAsking] = useState<"cancel" | "reload" | null>(null);
  const [deleting, setDeleting] = useState(false);

  const label = read.data?.root.label ?? roots.data?.roots.find((r) => r.handle === handle)?.label;
  const discard = () => {
    setAsking(null);
    ed.stop();
  };
  const reload = () => {
    discard();
    void read.refetch();
  };

  let body;
  if (read.isPending) body = <ViewerSkeleton />;
  else if (read.isError) {
    body = (
      <ReadFailure
        error={read.error}
        knownRoot={roots.data?.roots.some((r) => r.handle === handle) ?? false}
        retry={() => void read.refetch()}
      />
    );
  } else {
    const file = read.data;
    body = (
      <>
        <FileHeader
          crumbs={[
            { label: spaceName, truncate: true },
            { label: file.root.label },
            ...parts.map((p) => ({ label: p })),
          ]}
          meta={metaOf(file, ed.edit !== null, phone)}
        />
        {/* Kept while editing: what is written past the cut still never reaches the agent. Above
            the editor, so a conflict or a failed save stays next to the text it is about. */}
        <MemoryCutBanner cut={file.memoryCut} />
        {ed.edit ? (
          <EditPane ed={ed} box={box} name={name} onReload={() => setAsking("reload")} />
        ) : (
          <FileViewer
            path={rest}
            bytes={file.bytes}
            content={file.content}
            renderFrame={(f) => <SpaceFrame path={path} frame={f} />}
          />
        )}
      </>
    );
  }

  return (
    <PageScaffold
      title={name}
      documentTitle={label ? `${name} · ${label}` : name}
      back={up}
      width="full"
      padded={false}
      media={<Icon icon={fileIconOf(name)} size={20} />}
      actions={
        <BarActions
          ed={ed}
          file={read.data}
          canChange={canChange}
          phone={phone}
          copy={rest}
          onCancel={() => (ed.dirty ? setAsking("cancel") : ed.stop())}
          onRefresh={refresh}
          onDelete={() => setDeleting(true)}
        />
      }
    >
      <div className="file-screen">{body}</div>
      <LeaveGuard dirty={ed.dirty} description={`Your changes to ${name} will be lost.`} />
      <DiscardDialog
        asking={asking}
        name={name}
        onStay={() => setAsking(null)}
        onDiscard={asking === "reload" ? reload : discard}
      />
      <DeleteSpacePathDialog
        target={deleting ? { path, kind: "file" } : null}
        onClose={() => setDeleting(false)}
        onDeleted={() => {
          toast({ title: `${name} deleted` });
          void navigate(up, { replace: true });
        }}
      />
    </PageScaffold>
  );
}

/** An .html page of the space's own files, sandboxed (these roots hold no PDF). */
function SpaceFrame({ path, frame }: { path: string; frame: FramePreview }) {
  return <Framed frame={frame} src={useSpaceFrame(path)} />;
}
