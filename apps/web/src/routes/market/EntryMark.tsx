import { AgentAvatar } from "@polvo/ui";
import { Clock, Hand, ScrollText, Zap } from "lucide-react";

import type { MarketEntry } from "../../api";

/** The picture at the start of a shelf row: an octopus, a page, or a clock. */
export function EntryMark({ entry, size = "md" }: { entry: MarketEntry; size?: "md" | "lg" }) {
  if (entry.kind === "agent") {
    return <AgentAvatar seed={entry.avatarSeed ?? entry.name} size={size} />;
  }
  const Icon =
    entry.kind === "skill"
      ? ScrollText
      : entry.trigger?.kind === "schedule"
        ? Clock
        : entry.trigger?.kind === "manual"
          ? Hand
          : Zap;
  return (
    <span className={`mk-mark mk-mark--${size}`} aria-hidden>
      <Icon size={size === "lg" ? 26 : 20} />
    </span>
  );
}
