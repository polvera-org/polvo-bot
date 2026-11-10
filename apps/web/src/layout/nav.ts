import {
  Blocks,
  Bot,
  FileText,
  MessageSquare,
  Network,
  Sparkles,
  Store,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { matchPath } from "react-router";

export interface NavEntry {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  /** Shown in the phone tab bar; the rest live under "More". */
  primary?: boolean;
}

/**
 * Every place in the app, in order. Complete for v1: later steps fill the pages behind these
 * links, they do not add entries. Settings sits in the sidebar footer, not here.
 */
export const NAV: NavEntry[] = [
  { to: "/", label: "Chat", icon: MessageSquare, end: true, primary: true },
  { to: "/agents", label: "Agents", icon: Bot, primary: true },
  { to: "/skills", label: "Skills", icon: Sparkles },
  { to: "/team", label: "Team", icon: Network },
  { to: "/automations", label: "Automations", icon: Workflow, primary: true },
  { to: "/pages", label: "Pages", icon: FileText, primary: true },
  { to: "/plugins", label: "Plugins", icon: Blocks },
  { to: "/market", label: "Market", icon: Store },
];

const TITLES: [pattern: string, title: string][] = [
  ["/chats", "Chats"],
  ["/agents/*", "Agents"],
  ["/skills/*", "Skills"],
  ["/team/*", "Team"],
  ["/automations/*", "Automations"],
  ["/pages/*", "Pages"],
  ["/plugins/*", "Plugins"],
  ["/market/*", "Market"],
  ["/settings/*", "Settings"],
];

/** Phone top-bar title for a path. Chat threads are titled by the caller (they need data). */
export function sectionTitle(pathname: string): string | undefined {
  return TITLES.find(([pattern]) => matchPath(pattern, pathname))?.[1];
}

/** `sessionId` when the path is a chat thread. */
export function threadId(pathname: string): string | undefined {
  return matchPath("/chat/:sessionId", pathname)?.params.sessionId;
}

/** Shown wherever a session has no title yet. */
export const UNTITLED_CHAT = "New chat";
