import { forwardRef, type CSSProperties, type HTMLAttributes } from "react";

export interface ScrollAreaProps extends HTMLAttributes<HTMLDivElement> {
  /** Max height before the area scrolls. Number = px, string = any CSS length. */
  maxHeight?: number | string;
}

/** Div wrapper that applies the themed `.polvo-scroll` styling plus a max height. */
export const ScrollArea = forwardRef<HTMLDivElement, ScrollAreaProps>(function ScrollArea(
  { maxHeight, className, style, ...rest },
  ref,
) {
  const limit: CSSProperties["maxHeight"] =
    typeof maxHeight === "number" ? `${maxHeight}px` : maxHeight;
  return (
    <div
      {...rest}
      ref={ref}
      className={["polvo-scroll", "polvo-scroll-area", className].filter(Boolean).join(" ")}
      style={{ maxHeight: limit, ...style }}
    />
  );
});
