import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { FileXIcon } from "@phosphor-icons/react/dist/csr/FileX";
import { FolderSimpleDashedIcon } from "@phosphor-icons/react/dist/csr/FolderSimpleDashed";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/csr/WarningCircle";
import type { SpaceFilesFileDto } from "@polvo/shared";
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
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";

import { ApiError, errorMessage, reasonOf } from "../../api/client";
import { spaceKey } from "../../api/queryClient";
import {
  useSaveSpaceFile,
  useSpaceFile,
  useSpaceRoots,
} from "../../api/spaceFiles";
import { LeaveGuard } from "../../components/LeaveGuard";
import { PageScaffold } from "../../components/PageScaffold";
import { useIsPhone } from "../../lib/viewport";
import { useActiveSpaceId } from "../../state/activeSpace";
import { useActiveSpace } from "../../state/useActiveSpace";
import { fileIconOf } from "./fileKind";
import { CopyPathButton, FileHeader } from "./FileScreen";
import { DeleteSpacePathDialog } from "./DeleteSpacePathDialog";
import { FileViewer, ViewerNotice, ViewerSkeleton } from "./FileViewer";
import { parseSpaceFileUrl } from "./spaceUrls";

import "./space-edit.css";

const backToFolders = (
  <Link className="polvo-link" to="/folders">
    Back to Folders
  </Link>
);

/**
 * Route `/folders/space/*`: one file of the space's own polvo files (shared knowledge or an
 * agent's memory). An editable text file has Edit (a plain text editor, Save, Cancel, Cmd/Ctrl+S,
 * a guard on unsaved changes); every file has Delete behind a confirmation. The handle in the URL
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
  return <SpaceFile key={path} path={path} />;
}

/** What the editor holds: the text and version it started from, and the owner's draft. */
interface Edit {
  base: string;
  version: string;
  draft: string;
}

/** A 409 on save that is not "the file changed": the file is no longer editable, or a folder. */
const NOT_A_CONFLICT = new Set(["not_editable", "not_a_file"]);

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
  const spaceName = useActiveSpace().space?.name || "This space";
  const refresh = () =>
    void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "spaceFiles") });

  const save = useSaveSpaceFile();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [conflict, setConflict] = useState(false);
  const [asking, setAsking] = useState<"cancel" | "reload" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  const dirty = edit !== null && edit.draft !== edit.base;
  const canSave = edit !== null && dirty && !save.isPending && !conflict;

  const label = read.data?.root.label ?? roots.data?.roots.find((r) => r.handle === handle)?.label;

  const startEdit = (file: SpaceFilesFileDto) => {
    if (!file.editable || file.version === null || file.content.kind !== "text") return;
    save.reset();
    setConflict(false);
    setEdit({ base: file.content.text, version: file.version, draft: file.content.text });
  };
  const stopEdit = () => {
    save.reset();
    setConflict(false);
    setAsking(null);
    setEdit(null);
  };

  const doSave = () => {
    if (!edit || !canSave) return;
    save.mutate(
      { path, text: edit.draft, version: edit.version },
      {
        onSuccess: () => {
          stopEdit();
          toast({ title: `${name} saved`, variant: "success" });
        },
        onError: (err) => {
          const r = reasonOf(err);
          if (err instanceof ApiError && err.status === 409 && !(r && NOT_A_CONFLICT.has(r))) {
            setConflict(true);
          }
        },
      },
    );
  };

  // the editor takes the focus when it opens
  const editing = edit !== null;
  useEffect(() => {
    if (editing) box.current?.focus();
  }, [editing]);

  // Cmd/Ctrl+S saves anywhere on the screen while editing (never the browser's own Save page)
  const saveRef = useRef(doSave);
  saveRef.current = doSave;
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing]);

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

  const cancel = () => (dirty ? setAsking("cancel") : stopEdit());
  const reload = () => {
    stopEdit();
    void read.refetch();
  };

  let body;
  if (read.isPending) body = <ViewerSkeleton />;
  else if (read.isError) {
    const gone = read.error instanceof ApiError && read.error.status === 404;
    const knownRoot = roots.data?.roots.some((r) => r.handle === handle) ?? false;
    if (gone && !knownRoot) {
      body = (
        <ViewerNotice
          icon={FolderSimpleDashedIcon}
          title="This folder isn't here any more."
          description="It was removed from this space."
          action={backToFolders}
        />
      );
    } else if (gone) {
      body = (
        <ViewerNotice
          icon={FileXIcon}
          title="This file isn't here any more."
          description="It was moved, renamed or deleted."
          action={backToFolders}
        />
      );
    } else {
      body = (
        <div className="file-screen__banner">
          <Banner
            tone="danger"
            icon={<Icon icon={WarningCircleIcon} />}
            title="Couldn't open this file."
            action={
              <Button size="sm" onClick={() => void read.refetch()}>
                Try again
              </Button>
            }
          >
            {errorMessage(read.error, "Something went wrong reading this file.")}
          </Banner>
        </div>
      );
    }
  } else {
    const file = read.data;
    // a text file whose shown text had values hidden: readable, never saved over
    const masked = file.content.kind === "text" && !file.editable;
    const meta = edit ? (
      <span>Editing. {phone ? "" : "Cmd+S or Ctrl+S saves."}</span>
    ) : masked ? (
      <span className="space-edit__note">
        Editing is off: some values in this file are hidden here, and saving would write the marks
        over them.
      </span>
    ) : file.editable ? null : (
      <span>Read only</span>
    );
    body = (
      <>
        <FileHeader
          crumbs={[
            { label: spaceName, truncate: true },
            { label: file.root.label },
            ...parts.map((p) => ({ label: p })),
          ]}
          meta={meta}
        />
        {edit ? (
          <div className="space-edit">
            {conflict ? (
              <Banner
                tone="warning"
                title="This file changed since you opened it."
                action={
                  <Button size="sm" onClick={() => setAsking("reload")}>
                    Reload
                  </Button>
                }
              >
                Your edit was not saved, so nothing was overwritten. Copy your text below if you want
                to keep it, then reload to see the file as it is now.
              </Banner>
            ) : save.isError ? (
              <Banner tone="danger" title={`Couldn't save ${name}.`}>
                {errorMessage(save.error, "Something went wrong. Try again.")}
              </Banner>
            ) : null}
            <Textarea
              ref={box}
              aria-label={`Text of ${name}`}
              className="space-edit__text polvo-scroll"
              value={edit.draft}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => setEdit({ ...edit, draft: e.target.value })}
            />
          </div>
        ) : (
          <FileViewer path={rest} bytes={file.bytes} content={file.content} />
        )}
      </>
    );
  }

  const file = read.data;
  const actions = edit ? (
    <>
      <Button variant="ghost" size="sm" onClick={cancel} disabled={save.isPending}>
        Cancel
      </Button>
      <Button variant="primary" size="sm" onClick={doSave} disabled={!canSave} loading={save.isPending}>
        Save
      </Button>
    </>
  ) : (
    <>
      {/* a phone's bar keeps room for the name: Edit is its icon, Refresh moves to the menu */}
      {file?.editable ? (
        phone ? (
          <IconButton
            aria-label="Edit"
            icon={<Icon icon={PencilSimpleIcon} />}
            onClick={() => startEdit(file)}
          />
        ) : (
          <Button
            size="sm"
            leadingIcon={<Icon icon={PencilSimpleIcon} />}
            onClick={() => startEdit(file)}
          >
            Edit
          </Button>
        )
      ) : null}
      {phone ? null : (
        <IconButton aria-label="Refresh" icon={<Icon icon={ArrowClockwiseIcon} />} onClick={refresh} />
      )}
      <CopyPathButton text={rest} />
      {file || phone ? (
        <Menu
          aria-label="File actions"
          trigger={(p) => (
            <IconButton {...p} icon={<Icon icon={DotsThreeIcon} />} aria-label="More actions" />
          )}
        >
          {phone ? (
            <MenuItem icon={<Icon icon={ArrowClockwiseIcon} />} onSelect={refresh}>
              Refresh
            </MenuItem>
          ) : null}
          {file ? (
            <MenuItem danger icon={<Icon icon={TrashIcon} />} onSelect={() => setDeleting(true)}>
              Delete file…
            </MenuItem>
          ) : null}
        </Menu>
      ) : null}
    </>
  );

  return (
    <PageScaffold
      title={name}
      documentTitle={label ? `${name} · ${label}` : name}
      back={up}
      width="full"
      padded={false}
      media={<Icon icon={fileIconOf(name)} size={20} />}
      actions={actions}
    >
      <div className={edit ? "file-screen file-screen--editing" : "file-screen"}>{body}</div>
      <LeaveGuard dirty={dirty} description={`Your changes to ${name} will be lost.`} />
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={asking === "reload" ? "Reload and lose your edit?" : "Discard your changes?"}
        description={
          asking === "reload"
            ? "The file will show as it is now. The text you typed will be gone."
            : `What you changed in ${name} will be lost.`
        }
        confirmLabel={asking === "reload" ? "Discard and reload" : "Discard changes"}
        cancelLabel="Keep editing"
        onConfirm={asking === "reload" ? reload : stopEdit}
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
