import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { CaretRightIcon } from "../../internal/icons.js";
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
  /** Plain-text name for the row's tooltip when `label` is not a string. */
  title?: string;
  disabled?: boolean;
  selected?: boolean;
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
}

/** An ARIA tree over flat rows: one tab stop, arrow keys, Home/End, Enter and Space. */
export function TreeView({
  items,
  onToggle,
  onActivate,
  emptyText,
  className,
  "aria-label": ariaLabel,
}: TreeViewProps) {
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const [focusId, setFocusId] = useState<string | null>(null);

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

  const act = (item: TreeItem) => {
    if (item.disabled) return;
    if (item.kind === "branch") onToggle(item.id);
    else onActivate(item.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number) => {
    if (event.target !== event.currentTarget) return;
    const item = items[index]!;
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
        const title = it.title ?? (typeof it.label === "string" ? it.label : undefined);
        return (
          <div
            key={it.id}
            ref={(el) => {
              if (el) rowRefs.current.set(it.id, el);
              else rowRefs.current.delete(it.id);
            }}
            role="treeitem"
            aria-level={it.depth + 1}
            aria-expanded={branch ? Boolean(it.expanded) : undefined}
            aria-selected={Boolean(it.selected)}
            aria-disabled={it.disabled ? true : undefined}
            tabIndex={it.id === stopId ? 0 : -1}
            className={cx(
              "polvo-tree__row",
              it.selected && "polvo-tree__row--selected",
              it.disabled && "polvo-tree__row--disabled",
            )}
            style={{ "--polvo-tree-depth": it.depth } as React.CSSProperties}
            onFocus={(e) => {
              if (e.target === e.currentTarget) setFocusId(it.id);
            }}
            onClick={() => {
              setFocusId(it.id);
              act(it);
            }}
            onKeyDown={(e) => onKeyDown(e, index)}
          >
            <span
              className={cx("polvo-tree__caret", it.expanded && "polvo-tree__caret--open")}
              aria-hidden="true"
            >
              {branch ? <Icon icon={CaretRightIcon} /> : null}
            </span>
            {it.icon != null ? (
              <span className="polvo-tree__icon" aria-hidden="true">
                {it.icon}
              </span>
            ) : null}
            <span className="polvo-tree__label" title={title}>
              {it.label}
            </span>
            {it.detail != null ? <span className="polvo-tree__detail">{it.detail}</span> : null}
            {it.trailing != null ? <span className="polvo-tree__trailing">{it.trailing}</span> : null}
          </div>
        );
      })}
    </div>
  );
}
