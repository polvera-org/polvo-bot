import { Sparkles } from "lucide-react";
import { forwardRef, useState, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";

export type AvatarSize = "xs" | "sm" | "md" | "lg";
/** `agent` renders the assistant look (accent-subtle + sparkle) so "done by Polvo" is recognizable. */
export type AvatarKind = "person" | "agent";

export interface AvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** Image URL. Missing or broken image falls back to initials. */
  src?: string;
  /** Accessible name; also the source of the derived initials. */
  name?: string;
  /** Explicit initials, overriding the ones derived from `name`. */
  initials?: string;
  size?: AvatarSize;
  kind?: AvatarKind;
}

/** First letter of the first and last word, or the first two letters of a single word. */
function deriveInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return "";
  const last = parts.length > 1 ? parts[parts.length - 1] : undefined;
  if (last && last !== first) return (first.charAt(0) + last.charAt(0)).toUpperCase();
  return first.slice(0, 2).toUpperCase();
}

export const Avatar = forwardRef<HTMLSpanElement, AvatarProps>(function Avatar(
  { src, name, initials, size = "md", kind = "person", className, ...rest },
  ref,
) {
  // Track the src that failed instead of a boolean so a new src retries automatically.
  const [failedSrc, setFailedSrc] = useState<string | undefined>(undefined);
  const showImage = kind === "person" && Boolean(src) && src !== failedSrc;
  const text = initials ?? deriveInitials(name ?? "");

  return (
    <span
      {...rest}
      ref={ref}
      className={cx(
        "polvo-avatar",
        `polvo-avatar--${size}`,
        kind === "agent" && "polvo-avatar--agent",
        className,
      )}
    >
      {kind === "agent" ? (
        <span
          className="polvo-avatar__glyph"
          role={name ? "img" : undefined}
          aria-label={name}
          aria-hidden={name ? undefined : true}
        >
          <Sparkles aria-hidden="true" />
        </span>
      ) : showImage ? (
        <img
          className="polvo-avatar__image"
          src={src}
          alt={name ?? ""}
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <span
          className="polvo-avatar__initials"
          role={name ? "img" : undefined}
          aria-label={name}
          aria-hidden={name ? undefined : true}
        >
          {text}
        </span>
      )}
    </span>
  );
});
