import type { SpaceFilesDeleteDto } from "@polvo/shared";
import { Banner, ConfirmDialog } from "@polvo/ui";

import { errorMessage } from "../../api/client";
import { useDeleteSpacePath } from "../../api/spaceFiles";
import { useOpenTabs } from "../../layout/tabs";
import { parseSpaceTabId } from "./spaceUrls";

import "./space-root.css";

/** What is about to go: a file or a folder inside a root, by its API path. */
export interface SpaceDeleteTarget {
  /** `<handle>/<path>`; never a bare handle (a root is not deletable). */
  path: string;
  kind: "file" | "folder";
}

/**
 * "Delete <name>?": the one confirmation before a space file or folder is deleted. Shows the path
 * inside its root (never the handle), says it can't be undone, and keeps a failure in the dialog.
 * Focus starts on Cancel; Escape cancels. The open tabs of what went are closed; `onDeleted` runs
 * after the delete, before the dialog closes.
 */
export function DeleteSpacePathDialog({
  target,
  onClose,
  onDeleted,
}: {
  target: SpaceDeleteTarget | null;
  onClose: () => void;
  onDeleted?: (gone: SpaceFilesDeleteDto) => void;
}) {
  const del = useDeleteSpacePath();
  const tabs = useOpenTabs();
  const path = target?.path ?? "";
  const inside = path.slice(path.indexOf("/") + 1);
  const name = inside.slice(inside.lastIndexOf("/") + 1);
  const folder = target?.kind === "folder";

  const close = () => {
    if (del.isPending) return;
    del.reset();
    onClose();
  };

  return (
    <ConfirmDialog
      open={target !== null}
      onClose={close}
      title={`Delete ${name}?`}
      description={
        <>
          <code className="space-delete__path">{inside}</code>
          <br />
          {folder
            ? "This deletes the folder and everything in it. This can't be undone."
            : "This can't be undone."}
        </>
      }
      confirmLabel={folder ? "Delete folder" : "Delete file"}
      tone="danger"
      irreversible
      loading={del.isPending}
      onConfirm={() => {
        if (!target || del.isPending) return;
        del.mutate(target.path, {
          onSuccess: (gone) => {
            const under = (p: string | null) =>
              p !== null && (p === gone.path || p.startsWith(`${gone.path}/`));
            tabs.prune(tabs.tabs.filter((t) => under(parseSpaceTabId(t.id))).map((t) => t.id));
            onDeleted?.(gone);
            del.reset();
            onClose();
          },
        });
      }}
    >
      {del.isError ? (
        <Banner tone="danger" title={`Couldn't delete ${name}.`}>
          {errorMessage(del.error, "Something went wrong. Try again.")}
        </Banner>
      ) : null}
    </ConfirmDialog>
  );
}
