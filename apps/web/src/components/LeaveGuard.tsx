import { Button, Dialog } from "@polvo/ui";
import { useRef } from "react";
import { useBlocker } from "react-router";

/**
 * "Leave without saving?": the one question every form asks before unsaved work is left behind.
 * "Keep editing" is the safe answer and holds the focus. A form that keeps a draft on this device
 * passes `onDiscard`, which adds "Throw the draft away" as the quiet third answer.
 */
export function LeaveDialog({
  open,
  title = "Leave without saving?",
  description,
  onStay,
  onLeave,
  onDiscard,
}: {
  open: boolean;
  title?: string;
  /** What happens to the work: lost, or kept as a draft. */
  description: string;
  onStay: () => void;
  onLeave: () => void;
  onDiscard?: (() => void) | undefined;
}) {
  const stay = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onStay}
      size="sm"
      title={title}
      description={description}
      initialFocusRef={stay}
      footer={
        <>
          {onDiscard ? (
            <Button variant="ghost" onClick={onDiscard}>
              Throw the draft away
            </Button>
          ) : null}
          <Button onClick={onLeave}>Leave</Button>
          <Button ref={stay} variant="primary" onClick={onStay}>
            Keep editing
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}

/**
 * The guard for a form with no draft: while `dirty`, leaving the screen asks first. Render it
 * once, anywhere in the screen.
 */
export function LeaveGuard({
  dirty,
  description = "What you changed on this screen will be lost.",
}: {
  dirty: boolean;
  description?: string;
}) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  return (
    <LeaveDialog
      open={blocker.state === "blocked"}
      description={description}
      onStay={() => blocker.reset?.()}
      onLeave={() => blocker.proceed?.()}
    />
  );
}
