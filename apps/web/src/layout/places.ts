import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { GearSixIcon } from "@phosphor-icons/react/dist/csr/GearSix";
import { GithubLogoIcon } from "@phosphor-icons/react/dist/csr/GithubLogo";
import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { ListChecksIcon } from "@phosphor-icons/react/dist/csr/ListChecks";
import { HouseIcon } from "@phosphor-icons/react/dist/csr/House";
import type { CallScreenArea, NavSectionId } from "@polvo/shared";
import type { IconGlyph } from "@polvo/ui";

import { house } from "./glyph";
import { tabAddressOf } from "./panes/address";

/**
 * The places of the app (docs/design/ux.md, "Information architecture"). Everything else
 * lives one tap inside one of them. Adding one is a design decision, not a code change: Review
 * (the owner's review queue) was added by the orchestration plan (`web-proto`); Home (the office,
 * where the team is drawn live) heads the strip, which a phone shows in its navigation drawer.
 * GitHub (the repositories the bot account reaches, #625) is the app's one GitHub entry.
 */
export type PlaceId =
  "overview" | "chats" | "review" | "automations" | "folders" | "github" | "settings";

export interface Place {
  id: PlaceId;
  label: string;
  /** The place's root screen: it has no back arrow, the strip is the way across. */
  to: string;
  /** A Phosphor glyph, bold unless asked otherwise (`weight="fill"` marks the current place). */
  icon: IconGlyph;
  /** Pinned to the foot of the strip. */
  foot?: boolean;
}

export const PLACES: readonly Place[] = [
  {
    id: "overview",
    label: "Home",
    to: "/office",
    icon: house(HouseIcon),
  },
  { id: "chats", label: "Chats", to: "/", icon: house(ChatCircleIcon) },
  { id: "review", label: "Review", to: "/review", icon: house(ListChecksIcon) },
  { id: "automations", label: "Automations", to: "/automations", icon: house(LightningIcon) },
  { id: "folders", label: "Folders", to: "/folders", icon: house(FolderIcon) },
  { id: "github", label: "GitHub", to: "/github", icon: house(GithubLogoIcon) },
  { id: "settings", label: "Settings", to: "/settings", icon: house(GearSixIcon), foot: true },
];

/**
 * The places in the owner's order. `stored` is `section_order`: ids first, in that order; a place
 * it does not name keeps its default place after them; an id that is no place is ignored. A
 * `foot` place (Settings) is always last, wherever the list puts it.
 */
export function orderPlaces(stored: readonly string[], places: readonly Place[] = PLACES): Place[] {
  const byId = new Map(places.map((p) => [p.id as string, p]));
  const seen = new Set<string>();
  const first: Place[] = [];
  for (const id of stored) {
    const place = byId.get(id);
    if (!place || place.foot || seen.has(id)) continue;
    seen.add(id);
    first.push(place);
  }
  const rest = places.filter((p) => !p.foot && !seen.has(p.id));
  return [...first, ...rest, ...places.filter((p) => p.foot)];
}

/**
 * The list to store after the owner moved places among the ones on screen. `shown` is what the
 * screen draws (the strip can show fewer than all), `moved` its new order: they take, in turn, the
 * seats the shown places held in the full order, so a place that is not on this screen keeps its
 * seat. Settings is never stored.
 */
export function storedAfterMove(
  full: readonly Place[],
  shown: readonly string[],
  moved: readonly string[],
): NavSectionId[] {
  const seats = new Set(shown);
  const queue = [...moved];
  return full
    .map((p) => (seats.has(p.id) ? (queue.shift() ?? p.id) : p.id))
    .filter((id) => !PLACES.find((p) => p.id === id)?.foot) as NavSectionId[];
}

/** First path segments that belong to each place. Agent setup and add-ons are tucked into Settings. */
const SEGMENTS: Record<string, PlaceId> = {
  "": "chats",
  chat: "chats",
  chats: "chats",
  office: "overview",
  review: "review",
  automations: "automations",
  folders: "folders",
  github: "github",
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
  // An empty pane's "Or browse your files" (`/tabs/<id>/files`) is the Folders place's sidebar
  // beside that pane; any other empty pane address belongs to no place.
  if (tabAddressOf(pathname)?.files) return "folders";
  return SEGMENTS[clean(pathname).split("/")[1] ?? ""] ?? null;
}

/** True on a place's root screen (its `to`): no back arrow, the strip is the way across. */
export function isRoot(pathname: string): boolean {
  const path = clean(pathname);
  return PLACES.some((p) => p.to === path);
}

/**
 * First path segments by the area of the app a live call reports (`CallScreen.page.area`): the
 * route folders under `routes/`, with `/` as `home`. Anything else is `other`.
 */
const AREAS: Record<string, CallScreenArea> = {
  "": "home",
  chat: "chat",
  chats: "chat",
  call: "call",
  calls: "call",
  agents: "agents",
  team: "team",
  office: "office",
  review: "review",
  automations: "automations",
  github: "github",
  skills: "skills",
  plugins: "plugins",
  settings: "settings",
};

/** The area a path belongs to, for a live call's screen report. */
export function areaOf(pathname: string): CallScreenArea {
  const [, first = "", second, third] = clean(pathname).split("/");
  // An agent's Calls list lives with the call screens (`routes/call/`).
  if (first === "chats" && third === "calls") return "call";
  // A marketplace listing lives under the Plugins page (`/plugins/catalog/*`).
  if (first === "plugins" && second === "catalog") return "market";
  return AREAS[first] ?? "other";
}

/**
 * Each area's plain name, the words the strip and Settings use for it: the page's name
 * in a screen report when the screen on show gave none.
 */
export const AREA_NAMES: Record<CallScreenArea, string> = {
  home: "Chats",
  chat: "Chat",
  call: "Call",
  agents: "Agents",
  team: "Who can ask whom",
  office: "Home",
  review: "Review",
  automations: "Automations",
  github: "GitHub",
  skills: "Skills",
  plugins: "Plugins",
  market: "Marketplace",
  settings: "Settings",
  other: "Polvo",
};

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
