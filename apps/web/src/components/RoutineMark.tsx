import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { Icon } from "@polvo/ui";

import "./routine-mark.css";

const GLYPH = { sm: 20, md: 24, lg: 44 } as const;

/**
 * A routine's mark, where an agent would show its face: a bolt printed on the page, with no tile
 * behind it, so it never reads as an agent. `md` fills a chat row's 44px slot.
 */
export function RoutineMark({ size = "md" }: { size?: keyof typeof GLYPH }) {
  return (
    <span className={`routine-mark routine-mark--${size}`} aria-hidden>
      <Icon icon={LightningIcon} size={GLYPH[size]} weight={size === "lg" ? "regular" : "bold"} />
    </span>
  );
}
