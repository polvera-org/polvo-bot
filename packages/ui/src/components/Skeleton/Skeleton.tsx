import { forwardRef, useEffect, useState, type CSSProperties, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";

export type SkeletonShape = "text" | "rect" | "circle";

export interface SkeletonProps extends HTMLAttributes<HTMLSpanElement> {
  shape?: SkeletonShape;
  /** Number = px, string = any CSS length. Defaults: text 100%, circle = height. */
  width?: number | string;
  height?: number | string;
}

const len = (v: number | string | undefined) => (typeof v === "number" ? `${v}px` : v);

/** A shimmering placeholder block. Decorative: announce loading on a container (see `SkeletonList`). */
export const Skeleton = forwardRef<HTMLSpanElement, SkeletonProps>(function Skeleton(
  { shape = "text", width, height, className, style, ...rest },
  ref,
) {
  const size: CSSProperties = { width: len(width), height: len(height) };
  return (
    <span
      {...rest}
      ref={ref}
      aria-hidden="true"
      className={cx("polvo-skeleton", `polvo-skeleton--${shape}`, className)}
      style={{ ...size, ...style }}
    />
  );
});

export interface SkeletonListProps extends HTMLAttributes<HTMLDivElement> {
  /** Placeholder rows. Default 3. */
  rows?: number;
  /** Show nothing for this many ms, so fast loads never flash. Default 200. */
  delay?: number;
  /** Announced to screen readers. Default "Loading". */
  label?: string;
}

/** List-row shaped loading state (never "Loading…" text). Appears after `delay`. */
export const SkeletonList = forwardRef<HTMLDivElement, SkeletonListProps>(function SkeletonList(
  { rows = 3, delay = 200, label = "Loading", className, ...rest },
  ref,
) {
  const [visible, setVisible] = useState(delay <= 0);
  useEffect(() => {
    if (delay <= 0) return;
    const timer = setTimeout(() => setVisible(true), delay);
    return () => clearTimeout(timer);
  }, [delay]);

  return (
    <div
      {...rest}
      ref={ref}
      role="status"
      aria-busy="true"
      className={cx("polvo-skeleton-list", className)}
    >
      <span className="polvo-sr-only">{label}</span>
      {visible
        ? Array.from({ length: rows }, (_, i) => (
            <div key={i} className="polvo-skeleton-list__row">
              <Skeleton shape="circle" width={20} height={20} />
              <div className="polvo-skeleton-list__text">
                <Skeleton width={`${60 - ((i * 13) % 25)}%`} height={14} />
                <Skeleton width={`${35 - ((i * 7) % 15)}%`} height={12} />
              </div>
            </div>
          ))
        : null}
    </div>
  );
});
