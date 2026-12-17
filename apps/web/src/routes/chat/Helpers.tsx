import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { TreeStructureIcon } from "@phosphor-icons/react/dist/csr/TreeStructure";
import { Button, Icon, Popover, Sheet } from "@polvo/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useChildren, type Child } from "../../api";
import { childrenGroups, childrenLabel, childrenSummary, openChildren } from "../../lib/children";
import { useIsPhone } from "../../lib/viewport";
import { ChildrenList } from "./ChildrenStrip";

const YOU = "waiting for you";

/**
 * "3 helpers · 1 waiting for you", using the strip's existing priority: your decision first, else
 * the first count (working comes first). Three spans, so a phone or a narrow pane keeps only the
 * number; the whole sentence stays in the label.
 */
function Summary({ list }: { list: readonly Child[] }) {
  const groups = childrenGroups(list);
  const priority = groups.find((g) => g.words === YOU) ?? groups[0];
  return (
    <>
      <span className="status-line__helpers-number">{list.length}</span>
      <span className="status-line__helpers-word"> {list.length === 1 ? "helper" : "helpers"}</span>
      {priority ? (
        <span className="status-line__helpers-state">
          {" · "}
          {priority.count} {priority.words}
        </span>
      ) : null}
    </>
  );
}

/** The status line's one compact Helpers trigger; its panel keeps every existing child action. */
export function Helpers({ threadId }: { threadId: string }) {
  const phone = useIsPhone();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  const list = openChildren(useChildren(threadId).data ?? []);
  // A closed helper's row leaves with its Close button, the confirmation's way back: focus would
  // fall to the page, so the open popover hands it to its trigger.
  useEffect(() => {
    if (open && !phone && document.activeElement === document.body) triggerRef.current?.focus();
  }, [list.length, open, phone]);
  if (list.length === 0) return null;
  // Your decision is the one thing the line prints in ink, as it does for unkept files.
  const waits = childrenGroups(list).some((g) => g.words === YOU);

  const trigger = (props: object) => (
    <Button
      {...props}
      variant="ghost"
      size="sm"
      className={`status-line__helpers${waits ? " is-waiting" : ""}`}
      data-testid="status-helpers"
      leadingIcon={<Icon icon={TreeStructureIcon} size={14} />}
      trailingIcon={<Icon icon={CaretDownIcon} size={12} />}
      aria-label={childrenLabel(list)}
      title={childrenLabel(list)}
    >
      <Summary list={list} />
    </Button>
  );
  const body: ReactNode = <ChildrenList list={list} onConfirmChange={setConfirming} />;
  return phone ? (
    <>
      {trigger({
        "aria-haspopup": "dialog",
        "aria-expanded": open,
        onClick: () => setOpen((v) => !v),
      })}
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Helpers"
        description={childrenSummary(list)}
        size="lg"
        padded={false}
        className="helpers-panel"
      >
        {body}
      </Sheet>
    </>
  ) : (
    <Popover
      open={open}
      onOpenChange={(next) => {
        // The confirmation is portaled too: a click in it is not an outside click for Helpers.
        if (!next && confirming) return;
        setOpen(next);
      }}
      placement="top-start"
      aria-label="Helpers"
      // The popover's layer is above the modal's: it steps under the confirmation (children.css).
      className={`helpers-panel${confirming ? " is-confirming" : ""}`}
      trigger={(props) =>
        trigger({
          ...props,
          ref: (node: HTMLElement | null) => {
            props.ref(node);
            triggerRef.current = node;
          },
        })
      }
    >
      {body}
    </Popover>
  );
}
