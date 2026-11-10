import { FileText, MessageCircle, Settings, Zap, type LucideIcon } from "lucide-react";

/**
 * The four places of the app (docs/design/ux.md, "Information architecture"). Everything else
 * lives one tap inside one of them. Adding a fifth is a design decision, not a code change.
 */
export type PlaceId = "chats" | "automations" | "pages" | "settings";

export interface Place {
  id: PlaceId;
  label: string;
  /** The place's root screen. On a phone, only these four show the dock. */
  to: string;
  icon: LucideIcon;
}

export const PLACES: readonly Place[] = [
  { id: "chats", label: "Chats", to: "/", icon: MessageCircle },
  { id: "automations", label: "Automations", to: "/automations", icon: Zap },
  { id: "pages", label: "Pages", to: "/pages", icon: FileText },
  { id: "settings", label: "Settings", to: "/settings", icon: Settings },
];

/** First path segments that belong to each place. Agent setup and add-ons are tucked into Settings. */
const SEGMENTS: Record<string, PlaceId> = {
  "": "chats",
  chat: "chats",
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

/** True on the four root screens: the ones that carry the dock on a phone. */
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
  if (first === "agents") return { agentId: second };
  if (first === "automations") return { automationId: second };
  return {};
}
