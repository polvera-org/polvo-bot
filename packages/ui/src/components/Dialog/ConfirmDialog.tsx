import { useRef, type ReactNode } from "react";

import { Button } from "../Button/index.js";
import { Dialog } from "./Dialog.js";

export type ConfirmTone = "danger" | "primary";

export interface ConfirmDialogProps {
  open: boolean;
  /** Called on Cancel, Escape, overlay click and the close button. */
  onClose: () => void;
  /** Runs on confirm. The dialog stays open; close it yourself when the work is done. */
  onConfirm: () => void;
  /** Phrase it as a question: "Delete this task?" */
  title: ReactNode;
  /** The consequence, one sentence: "This can't be undone." */
  description?: ReactNode;
  /** The verb, not "OK": "Delete task", "Publish". */
  confirmLabel: string;
  /** Default "Cancel". */
  cancelLabel?: string;
  /** `danger` (default) = solid danger confirm; `primary` = accent confirm. */
  tone?: ConfirmTone;
  /**
   * The action cannot be undone (a hard delete): the dialog wears the flame edge
   * (`Dialog tone="danger"`). Leave off for anything you can take back or redo.
   */
  irreversible?: boolean;
  /** Spinner on the confirm button while the action runs. */
  loading?: boolean;
  /** Extra content between the description and the actions. */
  children?: ReactNode;
}

/**
 * Yes/no confirmation built on `Dialog`. Focus starts on Cancel so a stray
 * Enter never runs a destructive action.
 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "danger",
  irreversible = false,
  loading = false,
  children,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      tone={irreversible ? "danger" : "default"}
      size="sm"
      initialFocusRef={cancelRef}
      className="polvo-confirm"
      footer={
        <>
          <Button ref={cancelRef} variant="ghost" onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === "danger" ? "danger" : "primary"}
            tone="solid"
            loading={loading}
            onClick={onConfirm}
            className="polvo-confirm__action"
          >
            {/* A label carrying a long name ("Delete ‹name>") ends in "…" instead of
                pushing the button past the dialog; the title still shows it whole. */}
            <span className="polvo-confirm__label">{confirmLabel}</span>
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}
