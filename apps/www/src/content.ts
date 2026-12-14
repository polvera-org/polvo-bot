/*
 * Every word on the landing page lives here, so it can be reviewed in one place.
 *
 * Rules: say only what the app does. No testimonials, logos of customers, user counts,
 * benchmarks or unconfirmed prices. The section headings are in Polvo's voice; everything a person has to
 * rely on (approvals, limits, "yours") is in plain third person. Words inside a mock are the
 * app's own words wherever the app has them. Anything that does not exist yet is marked "Soon".
 */
import type { IconName } from "./lib/icons";

/** The product's home on the web. The app itself runs on the owner's machine, not there. */
export const DOMAIN = "polvo.work";

export const REPOSITORY = {
  href: "https://github.com/polvera-org/polvo-bot",
  label: "View polvo on GitHub",
} as const;

// Enable the section and both navigation links together once the FAQ is ready.
export const SHOW_FAQ = false;

export const NAV_LINKS = [
  { label: "Product", href: "#board" },
  { label: "Subscriptions", href: "#subscriptions" },
  { label: "How it works", href: "#loop" },
  { label: "Pricing", href: "#pricing" },
  ...(SHOW_FAQ ? [{ label: "FAQ", href: "#faq" }] : []),
] as const;

export const HERO = {
  heading: ["From", "backlog", "to", "tested", "pull", "requests."],
  pitch:
    "Polvo churns through your backlog, coordinating coding agents in isolated sandboxes. They build, review and test each change, then send you a pull request with test results for approval.",
  secondary: { label: "See how it works", href: "#loop" },
} as const;

/* ------------------------------------------------------------------ */
/* The first fold: one job, played from the first message to the result */
/* ------------------------------------------------------------------ */

export type DemoStepId =
  "rest" | "typing" | "sent" | "plan" | "handoff" | "scout" | "ask" | "tap" | "allowed" | "result";

/** The loop the demo plays, in order, with how long each moment is held (seconds). */
export const DEMO_STEPS: readonly { id: DemoStepId; seconds: number }[] = [
  /* the overview, still: the opening view */
  { id: "rest", seconds: 2.6 },
  { id: "typing", seconds: 2.4 },
  { id: "sent", seconds: 0.9 },
  { id: "plan", seconds: 2.2 },
  /* these two are watched in the overview: who got what, and who hands on */
  { id: "handoff", seconds: 2.4 },
  { id: "scout", seconds: 2.6 },
  { id: "ask", seconds: 4 },
  { id: "tap", seconds: 0.7 },
  { id: "allowed", seconds: 1.6 },
  { id: "result", seconds: 6 },
];

export const DEMO = {
  caption:
    "In this demo, Ori coordinates a release and asks before publishing. Usage rings, file handoffs and the diagram code view are not in the app yet.",
  beats: [
    { label: "You ask", from: "typing" },
    { label: "Ori plans", from: "plan" },
    { label: "The team works", from: "handoff" },
    { label: "You approve", from: "ask" },
    { label: "Done", from: "result" },
  ],
  chats: "Chats",
  lead: "Ori",
  leadIdle: "Your main agent",
  you: "Turn the webhook fix in ENG-128 into a private release notes page.",
  composer: "Message Ori",
  thinking: "Thinking…",
  writing: "Writing…",
  working: "Working…",
  needs: "Needs your OK",
  waitingScout: "Waiting for Mila",
  waitingPixel: "Waiting for Pixel",
  plan: "Mila will check the test results and Pixel will build the page. I’ll ask before publishing.",
  scout: {
    name: "Mila",
    idle: "Looks things up, with sources.",
    title: "Ori asked Mila",
    task: "Check the test report for ENG-128",
    workingLine: "Working on it…",
    done: "All 18 tests passed, including the retry case.",
  },
  pixel: {
    name: "Pixel",
    idle: "Builds a small website.",
    title: "Ori asked Pixel",
    task: "Build the release notes page",
    workingLine: "Working on it…",
    done: "Published version 1 of the release notes.",
    stopped: "Stopped. Nothing was published.",
  },
  /* Pixel's helper: Pixel asks Pena for the words at the top of the page */
  quill: {
    name: "Pena",
    idle: "Writes in your voice.",
    task: "Summarize the webhook fix in two lines",
    done: "Wrote the summary for ENG-128.",
  },
  others: [{ who: "juno", name: "Iza", preview: "Plans the next steps.", time: "Mon" }],
  leadDone: "The release notes are live.",
  approval: {
    status: "Needs your OK",
    action: "Publish page",
    summary: "Publish the release notes for ENG-128, visible only to you.",
    allow: "Allow",
    deny: "Not now",
    yes: "You said yes",
    yesNote: "Done as asked.",
    no: "You said no",
    noNote: "Nothing was published.",
  },
  denied: "OK. The page stays a draft that only you can open. Tell me when you want it live.",
  answer:
    "Your private release notes are live. They cover the retry fix and link to all 18 passing tests.",
  receipt: "Worked 4 min · 9 steps",
  cost: "about $0.31",
  time: "14:06",
  /* what the line under the app says: playing, or stopped because you took over */
  hint: "Select an agent to read their chat, or open Overview to see who’s working.",
  taken: "The job is waiting for your approval. You can still explore the workspace.",
  answered: "You answered. Look around, or hand the job back.",
  replay: "Play the job again",
  back: "Back to the finished job",
} as const;

/* ------------------------------------------------------------------ */
/* The app's places, and what the hero shows when you open one         */
/* ------------------------------------------------------------------ */

/**
 * The places of the app, in the app's own words and icons (apps/web/src/layout/places.ts), plus
 * Overview (`/office`), which the app puts first in its strip on wide screens and reaches from the
 * line above the chat list on a phone. On the page they stand in a strip to the left of the chat
 * list, as in the app; `foot` puts one at the bottom of it.
 */
export type PlaceId = "chats" | "overview" | "review" | "automations" | "pages" | "settings";

export const PLACES: readonly { id: PlaceId; label: string; icon: IconName; foot?: boolean }[] = [
  { id: "chats", label: "Chats", icon: "chats" },
  { id: "overview", label: "Overview", icon: "overview" },
  { id: "review", label: "Review", icon: "plan" },
  { id: "automations", label: "Automations", icon: "bolt" },
  { id: "pages", label: "Pages", icon: "pages" },
  { id: "settings", label: "Settings", icon: "settings", foot: true },
];

export const PLACES_LABEL = "Places";
/** What the lime dot on Chats counts, for screen readers (the app's words). */
export const PLACES_WAITING = "waiting for you";

/** A chat with one agent of the team, as it stands. Each is short and about the same release. */
export interface Talk {
  /** The line under the name while the agent has nothing going on. */
  sub: string;
  composer: string;
  lines: readonly { from: "you" | "agent"; text: string }[];
  /** A diagram at the end of the last answer: its boxes in order, and the source it is drawn from. */
  diagram?: { label: string; steps: readonly (readonly [string, string])[]; code: string };
  /** Files the agent hands over with its last answer. */
  files?: readonly { name: string; size: string }[];
}

export const TALK_WORDS = {
  view: "Diagram view",
  preview: "Preview",
  code: "Code",
  files: "Files",
  download: "Download",
  open: "Open",
} as const;

export const TALKS: Readonly<Record<"scout" | "pixel" | "quill" | "juno", Talk>> = {
  scout: {
    sub: "Looks things up, with sources.",
    composer: "Message Mila",
    lines: [
      { from: "you", text: "Which test caught the duplicate webhook?" },
      {
        from: "agent",
        text: "The timeout test. It simulates a lost response after the receiver processes the first delivery.",
      },
      { from: "you", text: "What happens on retry now?" },
      {
        from: "agent",
        text: "The retry uses the same event ID. The receiver recognizes it and skips the duplicate.",
      },
    ],
    files: [
      { name: "test-results.csv", size: "1 KB" },
      { name: "sources.md", size: "2 KB" },
    ],
  },
  pixel: {
    sub: "Builds a small website.",
    composer: "Message Pixel",
    lines: [
      { from: "you", text: "Make the API reference easier to read on a phone." },
      {
        from: "agent",
        text: "I put each code sample below its endpoint and wrapped long URLs. Version 3 is ready to preview.",
      },
    ],
  },
  quill: {
    sub: "Writes in your voice.",
    composer: "Message Pena",
    lines: [
      { from: "you", text: "Write a release note for the webhook fix." },
      {
        from: "agent",
        text: "Webhook retries now reuse the original event ID so receivers can filter duplicate deliveries.",
      },
      { from: "you", text: "Shorter." },
      { from: "agent", text: "Retries now keep the same webhook event ID." },
    ],
  },
  juno: {
    sub: "Plans the next steps.",
    composer: "Message Iza",
    lines: [
      { from: "you", text: "Plan the rollout for ENG-128." },
      {
        from: "agent",
        text: "I’ll start with a staging replay and check for duplicates before the production rollout.",
      },
    ],
    diagram: {
      label:
        "Replay events in staging, check for duplicates, deploy to production and monitor retries.",
      steps: [
        ["Replay", "in staging"],
        ["Check", "duplicates"],
        ["Deploy", "to production"],
        ["Monitor", "retries"],
      ],
      code: [
        "flowchart LR",
        "  A[Replay in staging] --> B[Check duplicates]",
        "  B --> C[Deploy to production]",
        "  C --> D([Monitor retries])",
      ].join("\n"),
    },
    files: [{ name: "rollout-plan.md", size: "3 KB" }],
  },
};

/**
 * Soon: how much of each subscription's limit is used, low in the strip. The agents run on the
 * harnesses you already pay for; the app does not read their limits yet. `used` is a share of 100.
 */
export const USAGE = {
  soon: "Soon",
  items: [
    { id: "claude", name: "Claude", used: 62, of: "this week's limit", resets: "resets Friday" },
    {
      id: "cursor",
      name: "Cursor",
      used: 34,
      of: "this month's limit",
      resets: "resets on the 1st",
    },
  ],
} as const;

/**
 * Overview: who is working and what waits on you. The app draws it as the team picture; here it
 * is that chart, with the same facts as a list. The header counts the octopuses drawn ("3 of 5 working"),
 * the lead among them. The app's own line counts runs against its limit ("2 of 4 running"),
 * which next to five octopuses read as a miscount.
 */
export const OVERVIEW = {
  title: "Overview",
  working: "working",
  waiting: "Waiting for you",
  nothing: "Nothing waits on you.",
  team: "Your team",
  ask: "Ori wants to publish private release notes for ENG-128.",
  forLead: "For Ori:",
  words: { needs: "Needs you", working: "Working" },
} as const;

/* ------------------------------------------------------------------ */
/* Overview: the team, as a chart and as a list                        */
/* ------------------------------------------------------------------ */

export type FolderId = "docs-site" | "rollouts";
export type ReachId = "memory" | "skills" | "connections";
type OfficeWho = "polvo" | "scout" | "pixel" | "quill" | "juno";

export interface OfficeMember {
  who: OfficeWho;
  /** Its job in one word; "Lead" for Ori. */
  role: string;
  /** Its default folder. Null: a chat with no folder runs in a scratch copy. */
  folder: FolderId | null;
}
export interface OfficeFolder {
  id: FolderId;
  name: string;
  uses: readonly OfficeWho[];
}
export interface OfficeReach {
  id: ReachId;
  name: string;
  items: readonly { name: string; reach: readonly OfficeWho[] }[];
}

/**
 * The team of this page's example workspace: who can ask whom (the chart), which folder each works
 * in, and what the team can reach. The lines are this workspace's own: the catalog suggests only the
 * main agent's lines, and Pixel asking Pena for page copy is one the owner drew.
 */
export const OFFICE = {
  label: "Your team: who can ask whom",
  chart: "Team",
  list: "List",
  view: "Overview as",
  you: "You",
  members: [
    { who: "polvo", role: "Lead", folder: null },
    { who: "scout", role: "Research", folder: null },
    { who: "pixel", role: "Pages", folder: "docs-site" },
    { who: "juno", role: "Planning", folder: "rollouts" },
    { who: "quill", role: "Writing", folder: "docs-site" },
  ] satisfies OfficeMember[],
  /* who can ask whom, top down */
  edges: [
    ["polvo", "scout"],
    ["polvo", "pixel"],
    ["polvo", "juno"],
    ["pixel", "quill"],
  ] satisfies [OfficeWho, OfficeWho][],
  folders: [
    { id: "docs-site", name: "docs-site", uses: ["pixel", "quill", "polvo"] },
    { id: "rollouts", name: "rollouts", uses: ["juno"] },
  ] satisfies OfficeFolder[],
  reach: [
    {
      id: "memory",
      name: "Memory",
      items: [
        { name: "each agent's own notes", reach: ["polvo", "scout", "pixel", "quill", "juno"] },
      ],
    },
    {
      id: "skills",
      name: "Skills",
      items: [
        { name: "Build a page", reach: ["pixel"] },
        { name: "Research brief", reach: ["scout"] },
        { name: "Write in the house voice", reach: ["quill", "pixel"] },
      ],
    },
    {
      id: "connections",
      name: "Connections",
      items: [
        { name: "Web search", reach: ["polvo", "scout", "pixel", "quill", "juno"] },
        { name: "GitHub", reach: ["pixel"] },
        { name: "Slack", reach: ["quill"] },
      ],
    },
  ] satisfies OfficeReach[],
  /* the words the chart, its sentences and its list are made of */
  words: {
    hierarchy: "You lead Ori. Ori asks Mila, Pixel and Iza. Pixel asks Pena.",
    working: "Working",
    needs: "Needs you",
    done: "Done",
    failed: "Couldn't finish its last task",
    failedWord: "Failed",
    paused: "Paused",
    workingIn: "Working in",
    for: "for",
    forLine: "For",
    needsOkCap: "Needs your OK",
    worksIn: "Works in",
    scratch: "Works in a scratch copy, not in a folder.",
    youTalkTo: "You talk to",
    asks: "asks",
    canAsk: "can ask",
    folder: "Folder",
    hereNow: "Working here now:",
    nobodyHere: "Nobody is working here now.",
    canUseIt: "can use it.",
    canUseThem: "can use them.",
    and: "and",
    folders: "Folders",
    reach: "What they can reach",
  },
} as const;

/** The other places, each as a small picture of the app's own screen: its title and first words. */
export const PLACE_NOTES = {
  review: {
    title: "Review",
    description:
      "Work your agents finished that needs your decision before it lands. Nothing here merges until you say so.",
    emptyTitle: "Nothing to review",
    empty:
      "When a lead's child changes more than the limits allow, or touches a sensitive file, it waits here for you.",
  },
  automations: {
    title: "Automations",
    description:
      "Work that starts by itself: on a schedule, or when something happens. One that is switched on reports in your chats.",
  },
  pages: {
    title: "Pages",
    description: "Web pages your agents built. Nobody but you can see a page until you publish it.",
    live: "Live now",
    rest: "Not live",
    restNote: "Only you can see these.",
    rows: [
      { name: "release-notes", line: "Version 1 · built by Pixel" },
      { name: "api-reference", line: "Version 3 · built by Pixel", draft: true },
    ],
  },
  settings: {
    title: "Settings",
    groups: [
      { title: "Your team", items: ["Agents", "Skills", "Who can ask whom", "Leads and merging"] },
      { title: "Add-ons", items: ["Plugins", "Marketplace"] },
      { title: "This space", items: ["Folders", "Keys & logins", "Budget"] },
      { title: "App", items: ["General", "Notifications", "About"] },
    ],
  },
} as const;

/* ------------------------------------------------------------------ */
/* Subscriptions                                                      */
/* ------------------------------------------------------------------ */

export const SUBSCRIPTIONS = {
  heading: "Bring your own subscriptions.",
  lead: "Use the AI plans you already pay for.",
  body: "Pick a tool for each agent. Let Codex write the fix and Claude review the diff.",
  providers: [
    { id: "claude", name: "Claude", access: "Claude Code" },
    { id: "codex", name: "Codex", access: "ChatGPT account" },
    { id: "cursor", name: "Cursor", access: "Cursor CLI" },
    { id: "pi", name: "Pi", access: "Provider API key" },
    { id: "sandcrab", name: "Sandcrab", access: "Provider API key" },
  ],
  note: "Sandcrab is our open-source Rust harness. It runs tools in a temporary sandbox. Your provider’s rates and usage limits apply.",
} as const;

export const LOOP = {
  eyebrow: "Inside the workspace",
  heading: "Follow every handoff in one chat.",
  lede: "See how Ori turns the fix for ENG-128 into release notes and asks before publishing.",
} as const;

export const MEMORY = {
  eyebrow: "Agent memory",
  heading: "Your agents learn how you work.",
  body: [
    "Each agent keeps its own notes. Start a new conversation and it remembers how you like to work, what you decided and why.",
    "A dedicated agent, Brain, maintains your shared knowledge base. It checks facts and records what changed so the next agent knows why a fix works.",
  ],
} as const;

export const CREATOR_QUOTE = {
  text: "“I had to leave the desk early for a family dinner and came back to 18 pull requests from polvo for me to review.”",
  name: "Nicolas Leão",
  role: "Polvo’s creator",
} as const;

export const BOARD = {
  heading: "Release board",
  demo: "Interactive demo",
  columns: ["Backlog", "In progress", "Code review", "Your approval"],
  owners: { builders: ["Ayan", "Pixel"], reviewer: "Vero" },
  unassigned: "Unassigned",
  you: "You",
  status: ["", "Writing tests", "Checking diff"],
  next: "Advance board",
  approve: "Approve",
  empty: "Caught up",
  approved: "Approved",
  opening: "Ori has five issues lined up for the team.",
  refill: "Ori queued five more issues.",
  drained: "The backlog is clear. Vero is reviewing two diffs.",
  assigned: (id: number, owner: string) => `Ori assigned ENG-${id} to ${owner}.`,
  reviewing: (id: number) => `Ori asked Vero to review ENG-${id}.`,
  ready: (id: number) => `ENG-${id} is ready for approval.`,
  passed: (count: number) => `${count} tests passed`,
  // Each pair is a job and the number of passing tests in its review.
  tasks: [
    ["Cache workspace settings", 12],
    ["Add keyboard shortcuts", 9],
    ["Retry failed uploads", 14],
    ["Fix sidebar focus order", 8],
    ["Index dashboard queries", 21],
    ["Add invoice filters", 16],
    ["Fix duplicate webhook delivery", 18],
    ["Show sync progress", 7],
    ["Validate invite links", 13],
    ["Add CSV export for invoices", 15],
    ["Expire unused sessions", 10],
    ["Fix mobile navigation", 8],
    ["Batch email reminders", 19],
    ["Add a billing history tab", 11],
    ["Handle API rate limits", 17],
    ["Label chart axes", 6],
    ["Deduplicate imports", 22],
    ["Restore draft replies", 9],
    ["Cache search results", 14],
    ["Fix date picker spacing", 5],
    ["Paginate audit logs", 16],
    ["Add a compact list view", 12],
    ["Skip empty exports", 10],
    ["Show offline status", 8],
  ],
} as const;

/* ------------------------------------------------------------------ */
/* Receipts and limits                                                 */
/* ------------------------------------------------------------------ */

export const BILL = {
  eyebrow: "Budgets and receipts",
  heading: "Set limits. See what each job cost.",
  body: [
    "Set a monthly budget or cap spending per job or agent. At the limit, work pauses for your approval.",
    "Each reply includes a receipt with the steps, time and cost. Estimates are marked.",
  ],
} as const;

/* ------------------------------------------------------------------ */
/* Phone                                                               */
/* ------------------------------------------------------------------ */

export type PhoneStepId = "rest" | "you" | "draft" | "ask" | "tap" | "posted";

export const PHONE_STEPS: readonly { id: PhoneStepId; seconds: number }[] = [
  { id: "rest", seconds: 1 },
  { id: "you", seconds: 1.5 },
  { id: "draft", seconds: 2.2 },
  { id: "ask", seconds: 2.6 },
  { id: "tap", seconds: 0.7 },
  { id: "posted", seconds: 5 },
];

export const PHONE = {
  eyebrow: "Anywhere",
  heading: "Review work on the go.",
  body: [
    "Add the web app to your phone’s home screen to read a reply or approve a request.",
    "Connect to your installation over your home network or a private tunnel.",
  ],
  mock: {
    title: "Pena",
    idle: "Writes in your voice.",
    working: "Writing…",
    needs: "Needs your OK",
    you: "Tell the releases channel about the webhook fix.",
    draft: "Here's the post. It goes out when you say so.",
    approval: {
      status: "Needs your OK",
      action: "Post to #releases on Slack",
      message: "ENG-128 fixes duplicate webhook deliveries on retry. All 18 tests passed.",
      facts: [["Where", "#releases"]],
      allow: "Allow",
      deny: "Not now",
      yes: "You said yes",
      yesNote: "Done as asked.",
    },
    posted: "Posted to #releases.",
    composer: "Message Pena",
    time: "9:41",
  },
  caption: "Check the exact Slack message before Pena posts it.",
} as const;

/* ------------------------------------------------------------------ */
/* Connections                                                         */
/* ------------------------------------------------------------------ */

export type ConnectionIcon = "slack" | "google" | "search" | "github" | "program" | "research";

/** Where an entry stands: there after setup, added or switched on in the app, or not there yet. */
export type MarketState = "builtin" | "available" | "soon";
export type MarketKind = "apps" | "agents" | "skills";
export type SkillIcon =
  "research" | "build" | "write" | "plan" | "done" | "review" | "program" | "learn" | "pages";

/**
 * What you can add to polvo, in three kinds. Everything listed exists in the code today
 * (packages/plugins, packages/web-tools, packages/bundles), in the catalog's own words, except
 * what is marked Soon. `items` are the apps.
 */
export const CONNECTIONS = {
  eyebrow: "Connections",
  heading: "Connect the tools you use.",
  lede: "Choose apps, agents and skills for each space. Use your own keys. Upcoming integrations are marked Soon.",
  soon: "Soon",
  kindLabel: "Kind",
  kinds: [
    { id: "apps", label: "Apps" },
    { id: "agents", label: "Agents" },
    { id: "skills", label: "Skills" },
  ] satisfies { id: MarketKind; label: string }[],
  states: { builtin: "Built in", available: "Available", soon: "Soon" } satisfies Record<
    MarketState,
    string
  >,
  legend:
    "Built in: there after setup. Available: you add it or switch it on in the app. Soon: not there yet.",
  items: [
    {
      icon: "slack",
      name: "Slack",
      text: "Message your agents from Slack. An agent posts to a channel only after you approve the exact text.",
      note: "Channel",
      state: "available",
      soon: false,
    },
    {
      icon: "google",
      name: "Google Workspace",
      text: "Next on the list.",
      note: "Tools",
      state: "soon",
      soon: true,
    },
    {
      icon: "search",
      name: "Web search",
      text: "Every agent can search the web, and ask a question that comes back with its sources.",
      note: "Tools",
      state: "builtin",
      soon: false,
    },
    {
      icon: "github",
      name: "GitHub",
      text: "An agent can open a pull request. It asks you first.",
      note: "Tools",
      state: "available",
      soon: false,
    },
    {
      icon: "program",
      name: "Claude Code and Cursor",
      text: "The AI programs your agents work through, signed in as you.",
      note: "Harness",
      state: "builtin",
      soon: false,
    },
    {
      icon: "research",
      name: "Research",
      text: "Follows the topics you name and writes a digest. It brings its own agent and a routine, switched off until you turn it on.",
      note: "Tools",
      state: "available",
      soon: false,
    },
  ] satisfies {
    icon: ConnectionIcon;
    name: string;
    text: string;
    note: string;
    state: MarketState;
    soon: boolean;
  }[],
  /* the bundled team (packages/bundles/content/agents). `seed` is its saved avatarSeed: the look is its @polvo/ui preset. */
  agentNote: "Brings",
  agents: [
    {
      seed: "otto-lead",
      name: "Ori",
      text: "Your main agent and thinking partner. Talk to it, and it gets the team on the job.",
      note: "Break down a request",
      state: "builtin",
    },
    {
      seed: "scout-researcher",
      name: "Mila",
      text: "Looks things up, checks facts and keeps the docs true, with sources.",
      note: "Research brief",
      state: "available",
    },
    {
      seed: "pixel-page-maker",
      name: "Pixel",
      text: "Designs and builds a small website, and asks you before it goes live.",
      note: "Build a page",
      state: "available",
    },
    {
      seed: "quill-writer",
      name: "Pena",
      text: "Writes posts, emails, pitches, docs and changelogs in your voice.",
      note: "Write in the house voice",
      state: "available",
    },
    {
      seed: "juno-planner",
      name: "Iza",
      text: "Designs how a change fits together and splits it into steps.",
      note: "Break down a request",
      state: "available",
    },
    {
      seed: "bram-builder",
      name: "Ayan",
      text: "Writes and fixes code in your workspace, test first.",
      note: "Make a code change",
      state: "available",
    },
    {
      seed: "noor-clarifier",
      name: "Noor",
      text: "Pins down what you mean, so everyone knows when it is done.",
      note: "Define done",
      state: "available",
    },
    {
      seed: "wren-reviewer",
      name: "Vero",
      text: "Checks a change, runs it, and says plainly what is wrong.",
      note: "Review a change",
      state: "available",
    },
    {
      seed: "sweep-operator",
      name: "Sweep",
      text: "Tidies up notes, memory and loose ends, and asks before deleting.",
      note: "Tidy a workspace",
      state: "available",
    },
  ] satisfies { seed: string; name: string; text: string; note: string; state: MarketState }[],
  /* nine of the catalog's sixteen skills (packages/bundles/content/skills) */
  skillNote: "Used by",
  skillsMore:
    "Seven more are in the app, including Find the root cause, Test it live and Catch me up.",
  skills: [
    {
      icon: "research",
      name: "Research brief",
      text: "Researches a question and answers it in one page, with sources.",
      note: "Mila",
      state: "available",
    },
    {
      icon: "build",
      name: "Build a page",
      text: "Builds a small website and asks you before it goes live.",
      note: "Pixel",
      state: "available",
    },
    {
      icon: "write",
      name: "Write in the house voice",
      text: "Keeps everything you write sounding like you.",
      note: "Pena, Pixel",
      state: "available",
    },
    {
      icon: "plan",
      name: "Break down a request",
      text: "Turns a big or fuzzy request into small steps in a sensible order.",
      note: "Ori, Iza",
      state: "builtin",
    },
    {
      icon: "done",
      name: "Define done",
      text: "Pins down what you mean, so everyone knows when the work is finished.",
      note: "Noor",
      state: "available",
    },
    {
      icon: "review",
      name: "Review a change",
      text: "Checks a change and says plainly what is wrong and what is fine.",
      note: "Vero",
      state: "available",
    },
    {
      icon: "program",
      name: "Make a code change",
      text: "Makes a small, tested change in the workspace and explains it.",
      note: "Ayan",
      state: "available",
    },
    {
      icon: "learn",
      name: "Keep memory tidy",
      text: "Keeps an agent's memory notes short, true and easy to find.",
      note: "Every agent",
      state: "builtin",
    },
    {
      icon: "pages",
      name: "Write a changelog",
      text: "Turns what changed into a short note people will actually read.",
      note: "Pena",
      state: "available",
    },
  ] satisfies { icon: SkillIcon; name: string; text: string; note: string; state: MarketState }[],
} as const;

/* ------------------------------------------------------------------ */
/* Automations                                                         */
/* ------------------------------------------------------------------ */

export const ROUTINES = {
  eyebrow: "Automations",
  heading: "Put recurring work on a schedule.",
  body: [
    "Run a task once or set a schedule. Results and approval requests arrive in the same chat.",
  ],
} as const;

/** What the still mocks show. Made-up jobs, told in the app's own words. */
export const MOCK = {
  tag: "The screens on this page are drawn from the app's real components, in the new look. The jobs are made up.",
  lead: "Ori",
  receipt: {
    title: "Pixel",
    sub: "Helping Ori",
    answer: "I published the private release notes for ENG-128 with a link to the test report.",
    line: "Worked 3 min · 7 steps",
    time: "14:06",
    steps: [
      "Loading the page template",
      "Reading the test report",
      "Adding the release summary",
      "Linking the test results",
      "Building the page",
      "Requesting approval to publish",
      "Publishing the private page",
    ],
    facts: "Took 3 min · 12 rounds · about $0.31",
    caption: "Open a receipt under any reply. “About” marks an estimate.",
  },
  routine: {
    title: "Automations",
    on: "On",
    off: "Off",
    rows: [
      {
        name: "Morning summary",
        when: "Every weekday at 08:00",
        what: "Ori posts what to focus on today.",
        enabled: true,
      },
      {
        name: "Friday changelog",
        when: "Every Friday at 16:00",
        what: "Pena writes up what changed this week.",
        enabled: false,
      },
      {
        name: "Weekly memory tidy-up",
        when: "Every Sunday at 18:00",
        what: "Ori merges and trims its memory notes.",
        enabled: false,
      },
    ],
    run: {
      who: "polvo",
      stamp: "Today, 08:00",
      status: "Done",
      said: "ENG-128 passed all 18 tests. Your release notes are ready for approval. Mila is tracing the slow dashboard queries.",
      note: "On schedule · took 38s",
      link: "See what it did",
    },
    caption: "The weekday summary arrives in your chat at 08:00.",
  },
  budget: {
    title: "Budget",
    spentIn: "Spent in",
    amount: "$12.40",
    of: "of $40.00 for the space",
    barLabel: "Spent 12 dollars 40 of a 40 dollar limit",
    whoTitle: "Who spent it",
    who: [
      { who: "polvo", name: "Ori", amount: "$5.10" },
      { who: "scout", name: "Mila", amount: "$3.85" },
      { who: "pixel", name: "Pixel", amount: "$2.60" },
      { who: "juno", name: "Iza", amount: "$0.85" },
    ],
    limitsTitle: "Where agents stop and ask",
    limits: [
      ["Whole space, per month", "$40.00"],
      ["A single job", "$2.00"],
      ["Mila, per month", "$10.00"],
    ],
    limitsNote:
      "At a limit an agent pauses and asks in its chat. You can let it carry on or leave it stopped. Nothing is lost.",
    paused: {
      sub: "Paused",
      title: "Paused at the spending limit",
      body: "This job paused at your $2.00 limit.",
      note: "Nothing is lost. Continue picks up where it stopped, with a fresh allowance.",
      go: "Continue",
      change: "Change the limit",
      caption: "Review the job before you resume it or raise the limit.",
    },
    caption: "Track spending by agent and set limits for the whole space.",
  },
} as const;

export const YOURS = {
  eyebrow: "Yours",
  heading: "Your infrastructure. Your AI accounts.",
  lede: "polvo is open source under the GNU AGPLv3. Inspect the code, run it on your own server and adapt it to your workflow.",
  points: [
    {
      title: "Run isolation",
      text: "Server installs run agents under separate Linux users. On supported servers, Sandcrab can give each run its own sandbox and remove it when the run ends.",
    },
    {
      title: "Your installation",
      text: "The app, your chats and your account live on the machine you run it on.",
    },
    {
      title: "Your own AI login",
      text: "Agents work through a program you already have, like Claude Code or Cursor, signed in as you. polvo only looks for it; it never installs one.",
    },
    {
      title: "Where your prompts go",
      text: "What you ask an agent is sent to that program's AI service, the same as when you use the program yourself.",
    },
    {
      title: "Yours to delete",
      text: "Delete a space, or your whole account, from Settings.",
    },
  ],
} as const;

export const FAQ_SECTION = {
  eyebrow: "Questions",
  heading: "Frequently asked questions.",
  items: [
    {
      question: "Is polvo a chatbot?",
      answer:
        "It is one chat that leads a team. You talk to your main agent, Ori unless you rename it. It answers simple things itself and hands the rest to agents that each do one kind of work, then reports back in plain words.",
    },
    {
      question: "What does it ask me about?",
      answer:
        "Publishing a page, opening a pull request, posting to Slack, and tools you haven't allowed yet, such as running a command or reading a file outside its folder.\n\nFor a command you can answer Always allow. Publishing, pull requests and Slack posts ask every time.",
    },
    {
      question: "What does it cost?",
      answer:
        "polvo doesn't charge you anything. The agents' work runs through your own AI program and its plan. polvo shows what each job cost and stops at the limits you set.",
    },
    {
      question: "Where does my data go?",
      answer:
        "The app and its data stay on your computer. What you ask an agent goes to the AI program you chose, under your own login, the same as when you use that program directly.",
    },
    {
      question: "Can I use it from my phone?",
      answer:
        "Yes. Add it to your home screen and it opens like an app. It is still your own polvo: the phone has to reach the computer it runs on, over your network or your own tunnel.",
    },
    {
      question: "Who is Polvo, and who is Ori?",
      answer:
        "Polvo is the app's mascot: it greets you here and walks you through setup. Your main agent is its own agent, called Ori unless you give it another name during setup, and you can rename any agent later.",
    },
  ],
} as const;

export const PRICING = {
  heading: "Pricing",
  limit: "Limited to the first 300 people",
  hosted: "Founding plan, hosted.",
  price: "$29",
  period: "/month",
  terms:
    "We host Polvo for you and lock in your rate for as long as you subscribe. Bring your own API key and pay your AI provider directly for model usage.",
  reserve: "Reserve my spot",
  notice: "No card today. We’ll email you before anything is charged.",
  selfHosted: "Self-hosted.",
  description:
    "Free and open source (AGPL-3.0). Run Polvo on your server and sign in to the AI tools you already pay for.",
  guide: "Read the install guide",
  guideHref: `${REPOSITORY.href}/blob/HEAD/docs/install.md`,
} as const;

export const FOOTER = {
  privacy: "This page sends one anonymous visit count: no cookies, nothing that identifies you.",
} as const;

export const CONTROLS = {
  toDark: "Switch to dark theme",
  toLight: "Switch to light theme",
  pause: "Pause motion",
  play: "Play motion",
  skip: "Skip to content",
  home: "polvo. Back to top.",
} as const;

/* ------------------------------------------------------------------ */
/* The legal pages (/terms, /privacy): their text is docs/legal/*.md    */
/* ------------------------------------------------------------------ */

export const LEGAL = {
  /** Link words for each legal page, by path. */
  pages: { "/terms": "Terms of Use", "/privacy": "Privacy Policy" } as Readonly<
    Record<string, string>
  >,
  home: "polvo. Back to the home page.",
  links: "Terms and privacy",
} as const;

/* ------------------------------------------------------------------ */
/* The waitlist (/waitlist): a short fold and the form, nothing else    */
/* ------------------------------------------------------------------ */

/** The landing's way to the waitlist. The questions themselves are in waitlist/form.json. */
export const JOIN = {
  label: "Join the waitlist",
} as const;

export const WAITLIST = {
  title: "Join the polvo waitlist",
  pitch:
    "Polvo assigns issues to coding agents in isolated sandboxes. They write the code, test it and review each other’s changes. You approve the diff.",
  polvo: "Polvo",
  plan: `Hosted founding plan · ${PRICING.price}${PRICING.period}`,
  planDetails: `${PRICING.limit}. Bring your own API key and pay your provider for model usage.`,
  fairPrice: "What would you pay per month for hosting alone, with model usage billed separately?",
  optionalSteps: "You can skip the next four steps.",
  progress: (step: number, total: number) => `${step} of ${total}`,
  continue: "Continue",
  next: "Next",
  back: "Back",
  skip: "Skip",
  optional: "optional",
  finish: "Join the waitlist",
  emailInvalid: "Enter an email address, like you@example.com.",
  termsRequired: "Accept the Terms of Use and Privacy Policy to join.",
  failed: "That didn't save. Check your connection and try again.",
  alreadyJoined: "You're already on the waitlist. We'll be in touch.",
  tooMany: "Too many tries from here. Wait a minute and try again.",
  refused: "We could not save this. Try again later.",
  expired:
    "That took a while, so the form started over. Your answers are still here: press Continue.",
  /** Link words for the pages a question points at, by path. */
  pages: LEGAL.pages,
  doneHeading: "You’re on the waitlist.",
  doneText: (email: string) => `We’ll send your invite to ${email} when a spot opens.`,
  home: "Back to Polvo",
  /** `/waitlist?characters`: every shape and colour of the character style, for review. */
  gallery: {
    heading: "Every character",
    lede: "Each agent is a familiar shape in one muted colour, with the same face. Its name picks both. Move the pointer close to the large ones.",
    team: "The team",
    shapes: "The shapes",
    colours: "Every shape in every colour",
    seeded: "Picked by name",
  },
  /** Names everything capture.ts sends without asking, as well as the answers. */
  privacy:
    "Only Polvo’s forms server receives your answers. We save each step along with the page that sent you here, campaign tags, which button brought you here and your browser's language.",
} as const;
