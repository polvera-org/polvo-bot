import {
  DndContext,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragCancelEvent,
  type DragEndEvent,
  type DragStartEvent,
  type Announcements,
  type Modifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";

export interface ReorderableItem {
  /** Stable id; the key and what `onReorder` returns. */
  id: string;
  /** Who or what it is, spoken when it is lifted, moved and dropped: "Researcher". */
  label: string;
}

export interface ReorderableItemState {
  /** A pointer or touch drag is carrying it. */
  dragging: boolean;
  /** The keyboard has lifted it (Space) and the arrows move it. */
  lifted: boolean;
  /** It cannot move and nothing can take its place. */
  pinned: boolean;
}

export interface ReorderableProps {
  /** The items in the order they are drawn. */
  items: readonly ReorderableItem[];
  /** The way the items run; arrows on this axis move a lifted item. */
  axis: "horizontal" | "vertical";
  /** Ids that cannot be moved and are never displaced: they keep their place. */
  pinned?: readonly string[];
  /** The new order, all ids, once an item is dropped somewhere new. Never called for a drop in place. */
  onReorder: (ids: string[]) => void;
  /** Draw one item. Its first focusable element is the one the keyboard lifts. */
  renderItem: (item: ReorderableItem, state: ReorderableItemState) => ReactNode;
  /** The tag around each item: `li` inside a `ul`. Default `div`. */
  itemAs?: "div" | "li";
  /** Class for each item's wrapper, for the parent's layout. */
  itemClassName?: string;
  /** Switch dragging off: items draw as they are. */
  disabled?: boolean;
  /**
   * Space, the arrows and Escape lift and move an item. Default true. Switch it off where the
   * items cannot be reordered by keyboard (a single item whose drag goes somewhere else), so a
   * press of Space does not lift something the arrows cannot move.
   */
  keyboard?: boolean;
  /** Called with true when an item is lifted (pointer or keyboard) and false when it is let go. */
  onLiftChange?: (lifted: boolean) => void;
  /**
   * While a pointer or touch carries an item outside the box of the element the items sit in:
   * where the pointer is, in client coordinates, on every move. Once with `null` when it comes
   * back inside, or when the drag is cancelled out there. The item itself stays on the axis.
   */
  onDragMove?: (id: string, point: ReorderablePoint | null) => void;
  /**
   * An item was let go outside that box: where the pointer was. The list does not reorder then;
   * what happens to the item is the caller's. Without it, a drop outside is a drop like any other.
   */
  onDropOutside?: (id: string, point: ReorderablePoint) => void;
  /** Words for the live region. Defaults are English. */
  strings?: Partial<ReorderableStrings>;
}

/** A pointer's place on screen, in client coordinates (`clientX`, `clientY`). */
export interface ReorderablePoint {
  x: number;
  y: number;
}

export interface ReorderableStrings {
  lifted: (label: string, position: number, total: number) => string;
  moved: (label: string, position: number, total: number) => string;
  dropped: (label: string, position: number, total: number) => string;
  cancelled: (label: string, position: number, total: number) => string;
  /** Let go outside the list, with `onDropOutside` set. */
  droppedOutside: (label: string) => string;
}

const STRINGS: ReorderableStrings = {
  lifted: (l, p, n) =>
    `Lifted ${l}, position ${p} of ${n}. Arrow keys move it, Space drops it, Escape cancels.`,
  moved: (l, p, n) => `${l}, position ${p} of ${n}.`,
  dropped: (l, p, n) => `Dropped ${l} at position ${p} of ${n}.`,
  cancelled: (l, p, n) => `Cancelled. ${l} is back at position ${p} of ${n}.`,
  droppedOutside: (l) => `Dropped ${l} outside the list.`,
};

const SILENT: Announcements = {
  onDragStart: () => undefined,
  onDragMove: () => undefined,
  onDragOver: () => undefined,
  onDragEnd: () => undefined,
  onDragCancel: () => undefined,
};

/**
 * dnd-kit's `AbstractPointerSensor.detach` leaves its capture-phase `document` click listener up
 * for 50 ms after a drag ends, even after unmount. `useSwallowClick` handles the post-drag click
 * itself (scoped to the carried item, cleared on the next task and on unmount), so flush dnd-kit's
 * document listeners as soon as the sensor ends or cancels.
 */
function withoutDanglingListeners<T extends { onEnd: () => void; onCancel: () => void }>(
  props: T,
  ref: { sensor?: object },
): T {
  const flush = () =>
    (
      ref.sensor as { documentListeners?: { removeAll?: () => void } } | undefined
    )?.documentListeners?.removeAll?.();
  return {
    ...props,
    onEnd: () => (flush(), props.onEnd()),
    onCancel: () => (flush(), props.onCancel()),
  };
}

class ReorderMouseSensor extends MouseSensor {
  constructor(props: ConstructorParameters<typeof MouseSensor>[0]) {
    const ref: { sensor?: object } = {};
    super(withoutDanglingListeners(props, ref));
    ref.sensor = this;
  }
}

class ReorderTouchSensor extends TouchSensor {
  constructor(props: ConstructorParameters<typeof TouchSensor>[0]) {
    const ref: { sensor?: object } = {};
    super(withoutDanglingListeners(props, ref));
    ref.sensor = this;
  }
}

/**
 * The click that follows a drag, when the pointer is let go over the item it carried: the browser
 * dispatches it right after `mouseup` in the same task, and would follow a link's `href` or click a
 * button. Swallow it only when the target is inside that carried item, clear on the next task (so a
 * later real click is never eaten) and on unmount (so it never leaks past the component).
 */
function useSwallowClick(): (node: HTMLElement | undefined) => void {
  const active = useRef<(() => void) | null>(null);
  const clear = useCallback(() => {
    const fn = active.current;
    active.current = null;
    fn?.();
  }, []);
  useEffect(() => clear, [clear]);
  return useCallback(
    (node: HTMLElement | undefined) => {
      clear();
      if (!node) return;
      const stop = (event: Event) => {
        if (!(event.target instanceof Node) || !node.contains(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        clear();
      };
      const timer = setTimeout(clear, 0);
      active.current = () => {
        document.removeEventListener("click", stop, true);
        clearTimeout(timer);
      };
      document.addEventListener("click", stop, true);
    },
    [clear],
  );
}

/** Where a mouse or touch event happened; the touch that ended for a `touchend`. */
function pointOf(event: Event): ReorderablePoint | null {
  if ("touches" in event) {
    const t = event as TouchEvent;
    const touch = t.touches[0] ?? t.changedTouches[0];
    return touch ? { x: touch.clientX, y: touch.clientY } : null;
  }
  if ("clientX" in event) {
    const m = event as MouseEvent;
    return { x: m.clientX, y: m.clientY };
  }
  return null;
}

const outsideOf = (box: DOMRect, p: ReorderablePoint) =>
  p.x < box.left || p.x > box.right || p.y < box.top || p.y > box.bottom;

/** The events the mouse and touch sensors follow; ours run first, in the capture phase. */
const CARRY_EVENTS = ["mousemove", "mouseup", "touchmove", "touchend"] as const;

const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";

/**
 * Move `from` to the place of `to` among the ids that are not pinned. A pinned id keeps its index.
 * Returns the same array when nothing changes.
 */
export function moveAmong(
  ids: readonly string[],
  from: string,
  to: string,
  pinned: readonly string[] = [],
): string[] {
  const out = [...ids];
  if (pinned.includes(from) || pinned.includes(to)) return out;
  const free = ids.filter((id) => !pinned.includes(id));
  const a = free.indexOf(from);
  const b = free.indexOf(to);
  if (a < 0 || b < 0 || a === b) return out;
  const [moved] = free.splice(a, 1);
  free.splice(b, 0, moved as string);
  return ids.map((id) => (pinned.includes(id) ? id : (free.shift() as string)));
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

function lockAxis(axis: "horizontal" | "vertical"): Modifier {
  return ({ transform }) =>
    axis === "horizontal" ? { ...transform, y: 0 } : { ...transform, x: 0 };
}

interface ItemProps {
  item: ReorderableItem;
  state: Omit<ReorderableItemState, "dragging">;
  as: "div" | "li";
  className: string | undefined;
  disabled: boolean;
  children: (dragging: boolean) => ReactNode;
  nodes: MutableRefObject<Map<string, HTMLElement>>;
  onKeyDown: (event: KeyboardEvent<HTMLElement>, id: string) => void;
  onBlur: (event: FocusEvent<HTMLElement>, id: string) => void;
}

function SortableItem({
  item,
  state,
  as,
  className,
  disabled,
  children,
  nodes,
  onKeyDown,
  onBlur,
}: ItemProps) {
  const off = disabled || state.pinned;
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: off ? { draggable: true, droppable: true } : false,
  });
  const ref = useCallback(
    (node: HTMLElement | null) => {
      setNodeRef(node);
      if (node) nodes.current.set(item.id, node);
      else nodes.current.delete(item.id);
    },
    [setNodeRef, nodes, item.id],
  );
  return createElement(
    as,
    {
      ref,
      className: cx(
        "polvo-reorderable__item",
        isDragging && "polvo-reorderable__item--dragging",
        state.lifted && "polvo-reorderable__item--lifted",
        className,
      ),
      "data-reorder-id": item.id,
      style: {
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
        transition,
      },
      ...(off ? {} : listeners),
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => onKeyDown(e, item.id),
      onBlur: (e: FocusEvent<HTMLElement>) => onBlur(e, item.id),
    },
    children(isDragging),
  );
}

/**
 * Follows a pointer or touch that carries an item, for `onDragMove` and `onDropOutside`: the box
 * is the element the items sit in. dnd-kit's own move delta is adjusted for scrolling, so the
 * pointer is read from the events themselves, on `window` in the capture phase (before the
 * sensors). Does nothing when neither callback is given.
 */
function useCarryOut(
  nodes: MutableRefObject<Map<string, HTMLElement>>,
  onDragMove: ReorderableProps["onDragMove"],
  onDropOutside: ReorderableProps["onDropOutside"],
  disabled: boolean,
) {
  const carry = useRef<{
    id: string;
    point: ReorderablePoint | null;
    outside: boolean;
    unlisten: () => void;
  } | null>(null);
  const outward = useRef({ onDragMove, onDropOutside });
  useLayoutEffect(() => {
    outward.current = { onDragMove, onDropOutside };
  });
  const end = useCallback(() => {
    const c = carry.current;
    carry.current = null;
    c?.unlisten();
    return c;
  }, []);
  useEffect(() => () => void end(), [end]);
  const boxOf = (id: string) => nodes.current.get(id)?.parentElement?.getBoundingClientRect();

  const start = (id: string, activator: Event) => {
    end();
    if (!outward.current.onDragMove && !outward.current.onDropOutside) return;
    const follow = (event: Event) => {
      const c = carry.current;
      const point = pointOf(event);
      if (!c || !point) return;
      c.point = point;
      if (event.type === "mouseup" || event.type === "touchend") return;
      const box = boxOf(id);
      const was = c.outside;
      c.outside = box !== undefined && outsideOf(box, point);
      if (c.outside) outward.current.onDragMove?.(id, point);
      else if (was) outward.current.onDragMove?.(id, null);
    };
    for (const type of CARRY_EVENTS) window.addEventListener(type, follow, true);
    carry.current = {
      id,
      point: pointOf(activator),
      outside: false,
      unlisten: () => {
        for (const type of CARRY_EVENTS) window.removeEventListener(type, follow, true);
      },
    };
  };
  /** The drag was cancelled: back inside, as far as the caller knows. */
  const cancel = useCallback(() => {
    const c = end();
    if (c?.outside) outward.current.onDragMove?.(c.id, null);
  }, [end]);
  // switched off while carrying: stop following, and say it is back
  useEffect(() => {
    if (disabled) cancel();
  }, [disabled, cancel]);
  /** Let go: true when it went to `onDropOutside` (where it was let go decides, not the last move). */
  const droppedOutside = (id: string) => {
    const c = end();
    const drop = outward.current.onDropOutside;
    const box = boxOf(id);
    if (!drop || !c?.point || !box || !outsideOf(box, c.point)) {
      // let go inside after a last move outside: back inside, before the drop is handled
      if (c?.outside) outward.current.onDragMove?.(id, null);
      return false;
    }
    drop(id, c.point);
    return true;
  };
  return { start, cancel, droppedOutside };
}

/**
 * A row or column of things the owner can put in another order: by mouse, by touch after a short
 * press, or from the keyboard. Built on dnd-kit; nothing else imports it.
 */
export function Reorderable({
  items,
  axis,
  pinned = [],
  onReorder,
  renderItem,
  itemAs = "div",
  itemClassName,
  disabled = false,
  keyboard = true,
  onLiftChange,
  onDragMove,
  onDropOutside,
  strings,
}: ReorderableProps) {
  const words = { ...STRINGS, ...strings };
  const sensors = useSensors(
    useSensor(ReorderMouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(ReorderTouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  );

  const byId = new Map(items.map((i) => [i.id, i]));
  // While the keyboard holds an item, the order it is being moved to shows; items that arrive or
  // leave meanwhile (a poll) are reconciled in, so the held order never goes stale.
  const [preview, setPreview] = useState<{ id: string; order: string[] } | null>(null);
  const live = items.map((i) => i.id);
  const order = preview
    ? [
        ...preview.order.filter((id) => byId.has(id)),
        ...live.filter((id) => !preview.order.includes(id)),
      ]
    : live;

  const [message, setMessage] = useState("");
  const nodes = useRef(new Map<string, HTMLElement>());
  const refocus = useRef<string | null>(null);
  const lifting = useRef(false);

  const liftChange = useRef(onLiftChange);
  useLayoutEffect(() => {
    liftChange.current = onLiftChange;
  });
  const setLifted = useCallback((on: boolean) => {
    if (lifting.current === on) return;
    lifting.current = on;
    liftChange.current?.(on);
  }, []);
  useEffect(
    () => () => {
      if (lifting.current) liftChange.current?.(false);
    },
    [],
  );

  const carried = useCarryOut(nodes, onDragMove, onDropOutside, disabled);
  const swallowClick = useSwallowClick();

  // A move re-inserts the node, which can drop focus in some browsers; put it back.
  useLayoutEffect(() => {
    const id = refocus.current;
    if (!id) return;
    refocus.current = null;
    const node = nodes.current.get(id);
    const target = node?.querySelector<HTMLElement>(FOCUSABLE);
    if (target && document.activeElement !== target) target.focus({ preventScroll: true });
  });

  const say = (kind: keyof ReorderableStrings, id: string, ids: readonly string[]) => {
    const label = byId.get(id)?.label ?? id;
    setMessage(words[kind](label, ids.indexOf(id) + 1, ids.length));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, id: string) => {
    if (disabled || !keyboard || pinned.includes(id)) return;
    const handle = nodes.current.get(id)?.querySelector<HTMLElement>(FOCUSABLE);
    if (event.target !== handle) return;
    if (!preview) {
      if (event.key === " " || event.code === "Space") {
        event.preventDefault();
        setPreview({ id, order: live });
        setLifted(true);
        say("lifted", id, live);
      }
      return;
    }
    if (preview.id !== id) return;
    const back = axis === "horizontal" ? "ArrowLeft" : "ArrowUp";
    const fwd = axis === "horizontal" ? "ArrowRight" : "ArrowDown";
    if (event.key === back || event.key === fwd) {
      event.preventDefault();
      event.stopPropagation();
      const free = order.filter((x) => !pinned.includes(x));
      const at = free.indexOf(id);
      const next = free[at + (event.key === fwd ? 1 : -1)];
      if (next === undefined) return;
      const moved = moveAmong(order, id, next, pinned);
      setPreview({ id, order: moved });
      refocus.current = id;
      say("moved", id, moved);
    } else if (event.key === " " || event.code === "Space") {
      event.preventDefault();
      event.stopPropagation();
      setPreview(null);
      setLifted(false);
      refocus.current = id;
      say("dropped", id, order);
      if (!same(order, live)) onReorder(order);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setPreview(null);
      setLifted(false);
      refocus.current = id;
      say("cancelled", id, live);
    }
  };

  // Leaving the item while it is held lets it go where it was.
  const onBlur = (event: FocusEvent<HTMLElement>, id: string) => {
    if (!preview || preview.id !== id) return;
    if (event.currentTarget.contains(event.relatedTarget)) return;
    setPreview(null);
    setLifted(false);
  };

  const onDragStart = (event: DragStartEvent) => {
    carried.start(String(event.active.id), event.activatorEvent);
    setLifted(true);
    say("lifted", String(event.active.id), live);
  };
  const onDragEnd = (event: DragEndEvent) => {
    setLifted(false);
    const from = String(event.active.id);
    swallowClick(nodes.current.get(from));
    if (carried.droppedOutside(from)) {
      setMessage(words.droppedOutside(byId.get(from)?.label ?? from));
      return;
    }
    const to = event.over ? String(event.over.id) : from;
    const next = moveAmong(live, from, to, pinned);
    say("dropped", from, next);
    if (!same(next, live)) onReorder(next);
  };
  const onDragCancel = (event: DragCancelEvent) => {
    carried.cancel();
    setLifted(false);
    swallowClick(nodes.current.get(String(event.active.id)));
  };

  return (
    <DndContext
      sensors={disabled ? [] : sensors}
      modifiers={[lockAxis(axis)]}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
      accessibility={{
        // dnd-kit calls every one of these on a drag: silent here, `Reorderable` speaks for itself
        announcements: SILENT,
        screenReaderInstructions: { draggable: "" },
      }}
    >
      <SortableContext
        items={order}
        strategy={
          axis === "horizontal" ? horizontalListSortingStrategy : verticalListSortingStrategy
        }
        disabled={disabled}
      >
        {order.map((id) => {
          const item = byId.get(id);
          if (!item) return null;
          const isPinned = pinned.includes(id);
          return (
            <SortableItem
              key={id}
              item={item}
              as={itemAs}
              className={itemClassName}
              disabled={disabled}
              nodes={nodes}
              state={{ lifted: preview?.id === id, pinned: isPinned }}
              onKeyDown={onKeyDown}
              onBlur={onBlur}
            >
              {(dragging) =>
                renderItem(item, { dragging, lifted: preview?.id === id, pinned: isPinned })
              }
            </SortableItem>
          );
        })}
      </SortableContext>
      <span className="polvo-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {message}
      </span>
    </DndContext>
  );
}
