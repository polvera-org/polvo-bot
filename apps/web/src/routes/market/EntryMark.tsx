import { ClockIcon } from "@phosphor-icons/react/dist/csr/Clock";
import { HandTapIcon } from "@phosphor-icons/react/dist/csr/HandTap";
import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { ScrollIcon } from "@phosphor-icons/react/dist/csr/Scroll";
import { AgentAvatar, Icon, type IconGlyph } from "@polvo/ui";

import type { MarketEntry, MarketKind } from "../../api";
import { agentSeed } from "../../lib/agents";

/**
 * What starts a routine, as an icon: a clock, a hand, or a bolt for anything else. Not told
 * (`undefined`), it is the clock, the plain sign for "a routine".
 */
export function triggerGlyph(trigger: string | null | undefined): IconGlyph {
  if (trigger === undefined || trigger === "schedule") return ClockIcon;
  return trigger === "manual" ? HandTapIcon : LightningIcon;
}

const AGENT_PX = { sm: 32, md: 44 } as const;
const ICON_PX = { sm: 20, md: 24 } as const;

/**
 * The picture at the start of a row: the agent itself, in its own look, or an icon printed on
 * the row for a skill (a page to read) or a routine (how it starts). No tile behind either.
 */
export function KindMark({
  kind,
  name,
  seed,
  trigger,
  size = "md",
}: {
  kind: MarketKind;
  name: string;
  /** The seed the API resolved for the agent (`avatarSeed`). Without it the name draws one. */
  seed?: string | null;
  /** How a routine starts: see `triggerGlyph`. */
  trigger?: string | null;
  size?: "sm" | "md";
}) {
  if (kind === "agent") {
    return (
      <AgentAvatar
        className="mk-mark"
        seed={agentSeed({ avatarSeed: seed ?? null, name })}
        size={AGENT_PX[size]}
      />
    );
  }
  return (
    <span className={`mk-mark mk-mark--${size}`} aria-hidden>
      <Icon icon={kind === "skill" ? ScrollIcon : triggerGlyph(trigger)} size={ICON_PX[size]} />
    </span>
  );
}

/** `KindMark` for a catalog entry. */
export function EntryMark({ entry, size = "md" }: { entry: MarketEntry; size?: "sm" | "md" }) {
  return (
    <KindMark
      kind={entry.kind}
      name={entry.name}
      seed={entry.avatarSeed}
      trigger={entry.trigger?.kind ?? null}
      size={size}
    />
  );
}
