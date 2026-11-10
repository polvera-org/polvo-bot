import { forwardRef, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";

export type ToolbarProps = HTMLAttributes<HTMLDivElement>;

/**
 * One row of list controls under the PageHeader: search, scope, filters, view switch.
 * Wraps on narrow screens. Use `ToolbarSpacer` to push the rest to the right.
 */
export const Toolbar = forwardRef<HTMLDivElement, ToolbarProps>(function Toolbar(
  { className, ...rest },
  ref,
) {
  return <div {...rest} ref={ref} className={cx("polvo-toolbar", className)} />;
});

export type ToolbarSpacerProps = HTMLAttributes<HTMLSpanElement>;

/** Flexible gap: everything after it aligns right. */
export const ToolbarSpacer = forwardRef<HTMLSpanElement, ToolbarSpacerProps>(function ToolbarSpacer(
  { className, ...rest },
  ref,
) {
  return (
    <span {...rest} ref={ref} aria-hidden="true" className={cx("polvo-toolbar__spacer", className)} />
  );
});
