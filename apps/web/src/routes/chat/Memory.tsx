import type { RunMemoryDto } from "@polvo/shared";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { Banner, Button, ConfirmDialog, Icon, Sheet, SkeletonList, useToast } from "@polvo/ui";
import { useState } from "react";

import {
  errorMessage,
  memoryRefusalOf,
  useRunMemory,
  useUndoRunMemory,
  type MemoryFileChange,
} from "../../api";
import { memoryLine, refusalWords } from "../../lib/memory";
import { useActiveSpace } from "../../state/useActiveSpace";
import { DiffFileView } from "./sheets";
import { plural } from "./words";

/** What an open private file says in a memory change: listed, never shown. */
const PRIVATE_NOTE = "A private file (keys or logins). What is in it is not shown.";

/** The first file worth opening: one with lines to show. */
const firstShown = (files: readonly MemoryFileChange[]) =>
  files.findIndex((f) => !f.hidden && f.patch !== null);

/**
 * What a run changed in its agent's memory, file by file, with Undo. A sheet, like the Changes
 * sheet, with the same rows. Undo asks first; it is a new commit in the memory's history that
 * puts the run's files back, and only the space's owner may do it (the server says so with a 403
 * when the client could not tell).
 */
export function MemorySheet({
  open,
  onClose,
  runId,
  agentName,
  undone,
  canUndo,
  onUndone,
}: {
  open: boolean;
  onClose: () => void;
  runId: string;
  agentName: string;
  /** The run says its change was undone (the sheet's own read may say so too). */
  undone: boolean;
  /** False where nothing may be changed (handed-off work, an archived chat). */
  canUndo: boolean;
  onUndone: () => void;
}) {
  const changes = useRunMemory(runId, open);
  const undo = useUndoRunMemory();
  const { toast } = useToast();
  const role = useActiveSpace().space?.role;
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  const data = changes.data;
  const isUndone = undone || Boolean(data?.undoSha);
  // A member never may; an unknown role shows the button and the server answers.
  const offerUndo = canUndo && role !== "member" && !isUndone && Boolean(data);
  const close = () => {
    setRefused(null);
    onClose();
  };

  const confirm = () =>
    undo.mutate(runId, {
      onSuccess: (res) => {
        setAsking(false);
        setRefused(null);
        onUndone();
        toast({
          title:
            res.files.length > 0
              ? `Undone. ${plural(res.files.length, "file")} put back as before.`
              : "Undone.",
          variant: "success",
        });
      },
      onError: (err) => {
        setAsking(false);
        const refusal = memoryRefusalOf(err);
        if (refusal?.reason === "memory_undone") onUndone();
        setRefused(
          refusal
            ? refusalWords(refusal)
            : errorMessage(err, "Couldn't undo this memory change. Try again."),
        );
      },
    });

  const shown = data ? firstShown(data.files) : -1;
  return (
    <>
      <Sheet
        open={open}
        onClose={close}
        size="lg"
        title="Memory"
        description={
          data
            ? `This run changed ${plural(data.total, "file")} in ${agentName}'s memory. Lines with + were added, lines with − were removed.`
            : undefined
        }
        footer={
          offerUndo ? (
            <Button
              leadingIcon={<Icon icon={ArrowCounterClockwiseIcon} />}
              loading={undo.isPending}
              onClick={() => setAsking(true)}
            >
              Undo…
            </Button>
          ) : undefined
        }
      >
        <div data-testid="memory-sheet">
          {refused ? (
            <Banner tone="warning" title="Not undone." data-testid="memory-refused">
              {refused}
            </Banner>
          ) : null}
          {isUndone ? (
            <p className="sheet-note" data-testid="memory-undone">
              You undid this change. The files are back as they were before this run.
            </p>
          ) : null}
          {changes.isPending ? (
            <SkeletonList label="Loading the memory change" rows={3} />
          ) : changes.isError ? (
            <Banner
              tone="danger"
              title="Couldn't load the memory change."
              action={
                <Button size="sm" onClick={() => void changes.refetch()}>
                  Try again
                </Button>
              }
            />
          ) : data ? (
            <>
              {data.truncated ? (
                <p className="sheet-note" data-testid="memory-truncated">
                  {data.files.length < data.total
                    ? `Showing ${data.files.length} of ${data.total} files. Some large files are not shown.`
                    : "Some files are too large to show here."}
                </p>
              ) : null}
              {data.files.length === 0 ? (
                <p className="sheet-note">No files to show.</p>
              ) : (
                <ul className="diff-files" role="list">
                  {data.files.map((f, i) => (
                    <DiffFileView
                      key={f.path}
                      file={f}
                      startOpen={i === shown}
                      privateNote={PRIVATE_NOTE}
                    />
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </div>
      </Sheet>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={confirm}
        loading={undo.isPending}
        tone="primary"
        title="Undo this memory change?"
        description={`The files this run changed go back to how they were before it. ${agentName} won't remember what it wrote here. The change stays in the memory's history.`}
        confirmLabel="Undo the change"
      />
    </>
  );
}

/**
 * The quiet line under a finished turn when its run changed the agent's memory: "Memory: 2 files
 * changed". It opens the sheet. Muted words, like the router's pick; it states and asks nothing.
 */
export function MemoryLine({
  runId,
  memory,
  agentName,
  canUndo,
}: {
  runId: string;
  memory: RunMemoryDto;
  agentName: string;
  canUndo: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Undone here, before the run is read again (it may sit on a page the cache no longer holds).
  const [undoneHere, setUndoneHere] = useState(false);
  const undone = memory.undone || undoneHere;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="chat-quiet chat-quiet--button chat-plain"
        aria-haspopup="dialog"
        data-testid="memory-line"
        onClick={() => setOpen(true)}
      >
        {memoryLine(memory.files, undone)}
        <span className="chat-sr">. Show what changed</span>
      </Button>
      <MemorySheet
        open={open}
        onClose={() => setOpen(false)}
        runId={runId}
        agentName={agentName}
        undone={undone}
        canUndo={canUndo}
        onUndone={() => setUndoneHere(true)}
      />
    </>
  );
}
