import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { GearSixIcon } from "@phosphor-icons/react/dist/csr/GearSix";
import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { ListChecksIcon } from "@phosphor-icons/react/dist/csr/ListChecks";
import type { IconGlyph } from "@polvo/ui";

import { house } from "./glyph";

/**
 * The places of the app (docs/design/ux.md, "Information architecture"). Everything else
 * lives one tap inside one of them. Adding one is a design decision, not a code change: Review
 * (the owner's review queue) was added by the orchestration plan (`web-proto`).
 */
export type PlaceId = "chats" | "review" | "automations" | "pages" | "settings";

export interface Place {
  id: PlaceId;
  label: string;
  /** The place's root screen. On a phone, only these show the dock. */
  to: string;
  /** A Phosphor glyph, bold unless asked otherwise (`weight="fill"` marks the current place). */
  icon: IconGlyph;
}

export const PLACES: readonly Place[] = [
  { id: "chats", label: "Chats", to: "/", icon: house(ChatCircleIcon) },
  { id: "review", label: "Review", to: "/review", icon: house(ListChecksIcon) },
  { id: "automations", label: "Automations", to: "/automations", icon: house(LightningIcon) },
  { id: "pages", label: "Pages", to: "/pages", icon: house(FileTextIcon) },
  { id: "settings", label: "Settings", to: "/settings", icon: house(GearSixIcon) },
];

/** First path segments that belong to each place. Agent setup and add-ons are tucked into Settings. */
const SEGMENTS: Record<string, PlaceId> = {
  "": "chats",
  chat: "chats",
  chats: "chats",
  review: "review",
  automations: "automations",
  pages: "pages",
  settings: "settings",
  agents: "settings",
  skills: "settings",
  team: "settings",
  plugins: "settings",
  market: "settings",
};

const clean = (pathname: string) => pathname.replace(/\/+$/, "") || "/";

/** The place a path belongs to, or null for a path the app does not know. */
export function placeOf(pathname: string): PlaceId | null {
  return SEGMENTS[clean(pathname).split("/")[1] ?? ""] ?? null;
}

/** True on the root screens: the ones that carry the dock on a phone. */
export function isRoot(pathname: string): boolean {
  const path = clean(pathname);
  return PLACES.some((p) => p.to === path);
}

/** What the open screen is about, so the chat list can keep that row lit. */
export function subjectOf(pathname: string): {
  threadId?: string;
  agentId?: string;
  automationId?: string;
} {
  const [, first, second] = clean(pathname).split("/");
  if (!second || second === "new") return {};
  if (first === "chat") return { threadId: second };
  // One agent's "All chats": its row stays lit.
  if (first === "chats") return { agentId: second };
  if (first === "agents") return { agentId: second };
  if (first === "automations") return { automationId: second };
  return {};
}
