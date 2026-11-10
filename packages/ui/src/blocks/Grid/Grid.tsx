import type { HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";

export type GridColumns = 1 | 2 | 3 | 4;

export interface GridProps extends HTMLAttributes<HTMLElement> {
  /** Columns on wide screens; collapses to 2 then 1 on narrower ones. Default 3. */
  columns?: GridColumns;
  /** `ul`/`ol` when every child is an `<li>`. Default `div`. */
  as?: "div" | "ul" | "ol";
}

/** Responsive 1–4 column grid. Layout primitive; children are any blocks or elements. */
export function Grid({ columns = 3, as: Tag = "div", className, ...rest }: GridProps) {
  return <Tag {...rest} className={cx("polvo-site-grid", className)} data-columns={columns} />;
}
