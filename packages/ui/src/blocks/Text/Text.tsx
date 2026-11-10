import { Markdown } from "../../components/Markdown/index.js";
import { cx } from "../../internal/cx.js";

export interface TextProps {
  /** Markdown source (GFM). Raw HTML is never rendered. */
  children: string;
  align?: "start" | "center";
  /** Reading width instead of full container width. Default true. */
  narrow?: boolean;
  className?: string;
}

/** Rich text from Markdown. Use it for prose; use the other blocks for structured content. */
export function Text({ children, align = "start", narrow = true, className }: TextProps) {
  return (
    <div
      className={cx("polvo-site-text", narrow && "polvo-site-text--narrow", className)}
      data-align={align}
    >
      <Markdown>{children}</Markdown>
    </div>
  );
}
