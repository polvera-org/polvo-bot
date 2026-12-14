import type { ReactNode } from "react";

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
}

/** Placeholder: a plain list. The ARIA tree (roving focus, arrows) lands in its own step. */
export function TreeView({ items, emptyText, ...rest }: TreeViewProps) {
  if (items.length === 0 && emptyText) return <p className="polvo-tree__empty">{emptyText}</p>;
  return (
    <ul className="polvo-tree" aria-label={rest["aria-label"]}>
      {items.map((it) => (
        <li key={it.id} className="polvo-tree__row" style={{ paddingInlineStart: it.depth * 12 }}>
          {it.label}
        </li>
      ))}
    </ul>
  );
}
