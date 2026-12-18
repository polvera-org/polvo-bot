import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";
import { CaretRightIcon } from "../../internal/icons.js";
import { useSwallowClick } from "../../internal/useSwallowClick.js";
import { Icon } from "../Icon/index.js";

export interface TreeItem {
  id: string;
  label: ReactNode;
  /** Nesting level, 0 for a root row. */
  depth: number;
  kind: "branch" | "leaf";
  /** Branches only: whether its children are listed after it. */
  expanded?: boolean;
  icon?: ReactNode;
  /** Quiet text at the row's end. */
  detail?: ReactNode;
  /** A small mark after the detail: a `Badge`, a status letter. The kit renders it, nothing more. */
  trailing?: ReactNode;
  /**
   * The row's own actions, at its end: one small control, usually a `Menu` behind an `IconButton`
   * (spread `tabIndex={-1}` onto it: the tree keeps one tab stop). Shown on hover, focus and
   * selection, always on touch. Shift+F10, the context-menu key and a right click on the row
   * press its first button. Clicks and keys inside never reach the row.
   */
  actions?: ReactNode;
  /** Plain-text name for the row's tooltip when `label` is not a string. */
  title?: string;
  disabled?: boolean;
  selected?: boolean;
  /**
   * The row can be carried with the mouse (see `onDragMove` and `onDrop` on the tree). Clicks,
   * keys and the row's menu work as before.
   */
  draggable?: boolean;
}

/** Where the pointer is, in viewport coordinates. */
export interface TreeDragPoint {
  x: number;
  y: number;
}

export interface TreeViewProps {
  /** The visible rows, in order, flattened. */
  items: readonly TreeItem[];
  onToggle: (id: string) => void;
  onActivate: (id: string) => void;
  "aria-label": string;
  /** Shown when `items` is empty. */
  emptyText?: string;
  className?: string;
  /**
   * A `draggable` row is being carried: its id and where the pointer is, on every move after the
   * pointer left the row by 6 px; `null` when the drag is cancelled (Escape, the window loses
   * focus, the tree unmounts). A drop does not call it: `onDrop` does.
   */
  onDragMove?: (id: string, point: TreeDragPoint | null) => void;
  /** The pointer was let go after a drag: the carried row's id and where. Not called after a cancel. */
  onDrop?: (id: string, point: TreeDragPoint) => void;
}

/** How far the pointer moves before a press becomes a drag. */
const DRAG_THRESHOLD = 6;
/** A press on these never starts a drag: they have their own jobs. */
const DRAG_IGNORE = ".polvo-tree__actions, button, a, input";

interface Carry {
  id: string;
  row: HTMLElement;
  startX: number;
  startY: number;
  /** Past the threshold. */
  active: boolean;
  /** Escape was pressed: nothing more is reported, the release is still swallowed. */
  cancelled: boolean;
  stop: () => void;
}

/** An ARIA tree over flat rows: one tab stop, arrow keys, Home/End, Enter and Space. */
export function TreeView({
  items,
  onToggle,
  onActivate,
  emptyText,
  className,
  onDragMove,
  onDrop,
  "aria-label": ariaLabel,
}: TreeViewProps) {
  const uid = useId();
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const [focusId, setFocusId] = useState<string | null>(null);
  const { draggingId, startDrag } = useRowDrag(onDragMove, onDrop);

  if (items.length === 0) {
    return emptyText ? <p className="polvo-tree__empty">{emptyText}</p> : null;
  }

  const stopId =
    (focusId !== null && items.some((it) => it.id === focusId) ? focusId : undefined) ??
    items.find((it) => it.selected)?.id ??
    items[0]!.id;

  const focusRow = (id: string | undefined) => {
    if (id === undefined) return;
    setFocusId(id);
    rowRefs.current.get(id)?.focus();
  };

  /** Press the row's first action (its menu's trigger), if it has one. */
  const openActions = (id: string): boolean => {
    const button = rowRefs.current
      .get(id)
      ?.querySelector<HTMLElement>(".polvo-tree__actions button:not(:disabled)");
    if (!button) return false;
    button.click();
    return true;
  };

  const act = (item: TreeItem) => {
    if (item.disabled) return;
    if (item.kind === "branch") onToggle(item.id);
    else onActivate(item.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number) => {
    if (event.target !== event.currentTarget) return;
    const item = items[index]!;
    if (isMenuKey(event)) {
      if (openActions(item.id)) event.preventDefault();
      return;
    }
    const branch = item.kind === "branch";
    switch (event.key) {
      case "ArrowDown":
        focusRow(items[index + 1]?.id);
        break;
      case "ArrowUp":
        focusRow(items[index - 1]?.id);
        break;
      case "Home":
        focusRow(items[0]?.id);
        break;
      case "End":
        focusRow(items[items.length - 1]?.id);
        break;
      case "ArrowRight": {
        if (!branch) return;
        if (!item.expanded) {
          if (!item.disabled) onToggle(item.id);
        } else {
          const next = items[index + 1];
          if (next && next.depth > item.depth) focusRow(next.id);
        }
        break;
      }
      case "ArrowLeft": {
        if (branch && item.expanded) {
          if (!item.disabled) onToggle(item.id);
          break;
        }
        for (let i = index - 1; i >= 0; i--) {
          if (items[i]!.depth < item.depth) {
            focusRow(items[i]!.id);
            break;
          }
        }
        break;
      }
      case "Enter":
      case " ":
        act(item);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div role="tree" aria-label={ariaLabel} className={cx("polvo-tree", className)}>
      {items.map((it, index) => {
        const branch = it.kind === "branch";
        const ids = partIds(`${uid}-${index}`);
        return (
          <div
            key={it.id}
            ref={(el) => {
              if (el) rowRefs.current.set(it.id, el);
              else rowRefs.current.delete(it.id);
            }}
            role="treeitem"
            aria-level={it.depth + 1}
            aria-labelledby={it.actions != null ? nameOf(it, ids) : undefined}
            aria-expanded={branch ? Boolean(it.expanded) : undefined}
            aria-selected={Boolean(it.selected)}
            aria-disabled={it.disabled ? true : undefined}
            tabIndex={it.id === stopId ? 0 : -1}
            className={cx(
              "polvo-tree__row",
              it.selected && "polvo-tree__row--selected",
              it.disabled && "polvo-tree__row--disabled",
              draggingId === it.id && "polvo-tree__row--dragging",
            )}
            style={{ "--polvo-tree-depth": it.depth } as React.CSSProperties}
            onFocus={(e) => {
              if (e.target === e.currentTarget) setFocusId(it.id);
            }}
            onClick={() => {
              setFocusId(it.id);
              act(it);
            }}
            onMouseDown={it.draggable && !it.disabled ? (e) => startDrag(e, it.id) : undefined}
            onKeyDown={(e) => onKeyDown(e, index)}
            onContextMenu={(e) => {
              if (it.actions == null) return;
              e.preventDefault();
              setFocusId(it.id);
              openActions(it.id);
            }}
          >
            <RowParts item={it} ids={ids} onLeaveActions={() => focusRow(it.id)} />
          </div>
        );
      })}
    </div>
  );
}

/**
 * Carrying a row with the left mouse button: a press that moves 6 px becomes a drag, reported to
 * `onDragMove` until `onDrop` (release) or a cancel (Escape, window blur, unmount). The click the
 * release would make on the row is swallowed. A row that is itself a link (a list row's overlay
 * anchor) is carried too: the browser's own drag of a link is stopped while one is carried.
 *
 * `startDrag(event, id, ignore)`: a press on `ignore` (a selector, default the tree's buttons,
 * links and inputs) never starts a drag. Call it from the row's `mousedown`.
 */
export function useRowDrag(onDragMove: TreeViewProps["onDragMove"], onDrop: TreeViewProps["onDrop"]) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const carry = useRef<Carry | null>(null);
  const handlers = useRef({ onDragMove, onDrop });
  useEffect(() => {
    handlers.current = { onDragMove, onDrop };
  });
  const swallowClick = useSwallowClick();

  /**
   * Cancel the drag: tell the caller (once, if it was past the threshold). After Escape the
   * listeners stay until the release so its click is swallowed; any other cancel stops them.
   */
  const cancel = useCallback((escape: boolean) => {
    const c = carry.current;
    if (!c) return;
    const live = c.active && !c.cancelled;
    if (live) {
      setDraggingId(null);
      handlers.current.onDragMove?.(c.id, null);
    }
    if (escape && live) {
      c.cancelled = true;
      return;
    }
    carry.current = null;
    c.stop();
  }, []);

  useEffect(() => () => cancel(false), [cancel]);

  const startDrag = useCallback(
    (event: ReactMouseEvent<HTMLElement>, id: string, ignore: string = DRAG_IGNORE) => {
      if (event.button !== 0 || event.defaultPrevented) return;
      const row = event.currentTarget;
      const target = event.target instanceof Element ? event.target : null;
      const ignored = target?.closest(ignore);
      if (ignored && row.contains(ignored)) return;
      cancel(false);
      const c: Carry = {
        id,
        row,
        startX: event.clientX,
        startY: event.clientY,
        active: false,
        cancelled: false,
        stop: () => {},
      };
      const onMove = (e: MouseEvent) => {
        if (c.cancelled) return;
        if (!c.active) {
          if (Math.hypot(e.clientX - c.startX, e.clientY - c.startY) < DRAG_THRESHOLD) return;
          c.active = true;
          setDraggingId(c.id);
        }
        handlers.current.onDragMove?.(c.id, { x: e.clientX, y: e.clientY });
      };
      const onUp = (e: MouseEvent) => {
        carry.current = null;
        c.stop();
        if (!c.active) return;
        swallowClick(c.row);
        if (c.cancelled) return;
        setDraggingId(null);
        handlers.current.onDrop?.(c.id, { x: e.clientX, y: e.clientY });
      };
      const onKey = (e: globalThis.KeyboardEvent) => {
        if (e.key !== "Escape" || !c.active || c.cancelled) return;
        e.preventDefault();
        e.stopPropagation();
        cancel(true);
      };
      const onBlur = () => cancel(false);
      // a link under the pointer would start the browser's own drag, which ends our mouse events
      const onNativeDrag = (e: Event) => e.preventDefault();
      document.addEventListener("dragstart", onNativeDrag);
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      document.addEventListener("keydown", onKey, true);
      window.addEventListener("blur", onBlur);
      c.stop = () => {
        document.removeEventListener("dragstart", onNativeDrag);
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.removeEventListener("keydown", onKey, true);
        window.removeEventListener("blur", onBlur);
      };
      carry.current = c;
    },
    [cancel, swallowClick],
  );

  return { draggingId, startDrag };
}

/** Shift+F10 or the context-menu key: open the row's actions. */
const isMenuKey = (e: KeyboardEvent<HTMLElement>) =>
  e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);

/** The ids of a row's parts, so a row with actions can be named by its own words only. */
const partIds = (base: string) => ({
  label: `${base}-label`,
  detail: `${base}-detail`,
  trailing: `${base}-trailing`,
});
type PartIds = ReturnType<typeof partIds>;

/** With actions, the row's name is its label, detail and trailing, not its menu button's label. */
const nameOf = (it: TreeItem, ids: PartIds) =>
  [ids.label, it.detail != null ? ids.detail : null, it.trailing != null ? ids.trailing : null]
    .filter(Boolean)
    .join(" ");

/** What a row draws: caret, icon, label, detail, trailing mark, then its own actions. */
function RowParts({
  item: it,
  ids,
  onLeaveActions,
}: {
  item: TreeItem;
  ids: PartIds;
  onLeaveActions: () => void;
}) {
  const title = it.title ?? (typeof it.label === "string" ? it.label : undefined);
  return (
    <>
      <span
        className={cx("polvo-tree__caret", it.expanded && "polvo-tree__caret--open")}
        aria-hidden="true"
      >
        {it.kind === "branch" ? <Icon icon={CaretRightIcon} /> : null}
      </span>
      {it.icon != null ? (
        <span className="polvo-tree__icon" aria-hidden="true">
          {it.icon}
        </span>
      ) : null}
      <span id={ids.label} className="polvo-tree__label" title={title}>
        {it.label}
      </span>
      {it.detail != null ? (
        <span id={ids.detail} className="polvo-tree__detail">
          {it.detail}
        </span>
      ) : null}
      {it.trailing != null ? (
        <span id={ids.trailing} className="polvo-tree__trailing">
          {it.trailing}
        </span>
      ) : null}
      {it.actions != null ? (
        <span
          className="polvo-tree__actions"
          // a menu is portaled but its events still bubble here: none of them is the row's
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            // on the trigger itself (focus is back there after Escape): back to the row
            const onTrigger = e.currentTarget.contains(e.target as Node);
            if (onTrigger && ["Escape", "ArrowLeft", "ArrowUp"].includes(e.key)) {
              e.preventDefault();
              onLeaveActions();
            }
          }}
        >
          {it.actions}
        </span>
      ) : null}
    </>
  );
}
