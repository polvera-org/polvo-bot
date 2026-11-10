import type { AgentAvatarState } from "../src/components/AgentAvatar/index.js";

export type Theme = "light" | "dark";
/** Page behind the dark pane: the theme's own `--polvo-bg`, night blue, or a near-black grey. */
export type Backdrop = "theme" | "night" | "neutral";

export interface PaneOptions {
  theme: Theme;
  animated: boolean;
  working: boolean;
  backdrop: Backdrop;
}

export const PANE_HEIGHT_MESSAGE = "polvo-avatar-preview:height";

export function paneUrl(o: PaneOptions): string {
  const q = new URLSearchParams({
    theme: o.theme,
    animated: o.animated ? "1" : "0",
    working: o.working ? "1" : "0",
    backdrop: o.backdrop,
  });
  return `./pane.html?${q.toString()}`;
}

export function readPaneOptions(search: string): PaneOptions {
  const q = new URLSearchParams(search);
  const backdrop = q.get("backdrop");
  return {
    theme: q.get("theme") === "dark" ? "dark" : "light",
    animated: q.get("animated") !== "0",
    working: q.get("working") === "1",
    backdrop: backdrop === "night" || backdrop === "neutral" ? backdrop : "theme",
  };
}

export const NAMES = [
  "Planner",
  "Researcher",
  "Reviewer",
  "Builder",
  "Writer",
  "Editor",
  "Scout",
  "Archivist",
  "Finance Bot",
  "Scheduler",
  "Tester",
  "Designer",
  "Analyst",
  "Curator",
  "Translator",
  "Librarian",
  "Ops",
  "Deployer",
  "Inbox",
  "Recruiter",
  "Support",
  "Sales",
  "Legal",
  "Security",
  "Data Wrangler",
  "Summariser",
  "Fact Checker",
  "Illustrator",
  "Narrator",
  "Producer",
  "Coach",
  "Tutor",
  "Pulse",
  "Digest",
  "Watcher",
  "Triage",
  "Refactorer",
  "Migrator",
  "Indexer",
  "Crawler",
  "Notetaker",
  "Minutes",
  "Budget",
  "Forecaster",
  "Reconciler",
  "Auditor",
  "Linter",
  "Profiler",
  "Benchmarker",
  "Release",
  "Changelog",
  "Docs",
  "Onboarding",
  "Survey",
  "Moderator",
  "Outreach",
  "Partnerships",
  "Community",
  "Brand",
  "Polvo",
];

/** The chat list mock: what a messenger home shows. */
export const CHATS: readonly {
  name: string;
  state: AgentAvatarState;
  line: string;
  time: string;
}[] = [
  {
    name: "Planner",
    state: "waiting",
    line: "Plan for the launch week is ready. Approve it?",
    time: "09:41",
  },
  {
    name: "Builder",
    state: "working",
    line: "Running the test suite (4 of 9 packages)",
    time: "09:38",
  },
  {
    name: "Reviewer",
    state: "idle",
    line: "Two notes on the pricing page, both small.",
    time: "09:12",
  },
  {
    name: "Finance Bot",
    state: "error",
    line: "Bank sync failed: the token expired.",
    time: "08:55",
  },
  {
    name: "Researcher",
    state: "idle",
    line: "Found three sources on the question you asked.",
    time: "Mon",
  },
  { name: "Scout", state: "idle", line: "Nothing new in the feeds this morning.", time: "Mon" },
];

export const BUBBLES: readonly { name: string; text: string; state?: AgentAvatarState }[] = [
  {
    name: "Planner",
    text: "Draft plan attached. The risky part is the migration.",
    state: "waiting",
  },
  { name: "Builder", text: "On it. I'll post when the build is green.", state: "working" },
  { name: "Reviewer", text: "Looks good to me." },
  { name: "Finance Bot", text: "I couldn't reach the bank.", state: "error" },
];
