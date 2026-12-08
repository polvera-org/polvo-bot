/*
 * Every word on the landing page lives here, so it can be reviewed in one place.
 *
 * Rules: say only what the app does. No testimonials, logos of customers, user counts,
 * benchmarks or prices. The section headings are in Polvo's voice; everything a person has to
 * rely on (approvals, limits, "yours") is in plain third person. Words inside a mock are the
 * app's own words wherever the app has them. Anything that does not exist yet is marked "Soon".
 */
import type { PolvoExpression } from "@polvo/ui";

import type { IconName } from "./lib/icons";

/**
 * Where "Open the app" goes: the root of the polvo web app on this machine, which decides between
 * first-run setup, sign-in and the chats. `VITE_APP_URL` at build time; the dev port otherwise.
 * The only link on this page that leaves it.
 */
export const APP_URL = appUrl(import.meta.env.VITE_APP_URL);

export function appUrl(configured: unknown): string {
  const base =
    typeof configured === "string" && configured.trim() !== ""
      ? configured.trim()
      : "http://localhost:4410";
  return `${base.replace(/\/+$/, "")}/`;
}

/** The product's home on the web. The app itself runs on the owner's machine, not there. */
export const DOMAIN = "polvo.work";

export const OPEN_APP = {
  label: "Open the app",
  note: "Opens the copy of polvo running on this computer.",
} as const;

export const NAV_LINKS = [
  { label: "Team", href: "#team" },
  { label: "Your OK", href: "#ok" },
  { label: "The loop", href: "#loop" },
  { label: "Phone", href: "#phone" },
  { label: "Connections", href: "#connections" },
  { label: "Yours", href: "#yours" },
] as const;

export const HERO = {
  eyebrow: "Runs on your own computer",
  greeting: "Hi, I'm Polvo!",
  pitch: "One chat with your main agent, a small team of AI agents behind it, all running on your own computer.",
  secondary: { label: "See how it works", href: "#team" },
  polvo: "Polvo, saying hello",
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
  { id: "ask", seconds: 2.4 },
  { id: "tap", seconds: 0.7 },
  { id: "allowed", seconds: 1.6 },
  { id: "result", seconds: 6 },
];

export const DEMO = {
  caption:
    "The app, playing one job from the first message to the result: you ask, Ori hands parts to Mila and Pixel, you approve publishing the page, and the answer comes back with what it took. A drawing of the real screens with a made-up job. You can click around it: each agent's chat, the overview and the other places open. Soon, not in the app yet: the usage rings on the strip, files handed over in a reply, and the Preview and Code switch on a diagram.",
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
  you: "What do the three pottery studios near us charge for a beginner class? Make it a page I can keep open.",
  composer: "Message Ori",
  thinking: "Thinking…",
  writing: "Writing…",
  working: "Working…",
  needs: "Needs your OK",
  waitingScout: "Waiting for Mila",
  waitingPixel: "Waiting for Pixel",
  plan: "On it. Mila looks up the prices and Pixel builds the page. I'll come back when it's ready, or if I need you.",
  scout: {
    name: "Mila",
    idle: "Looks things up, with sources.",
    title: "Ori asked Mila",
    task: "Look up the beginner class price at three studios",
    workingLine: "Working on it…",
    done: "Three prices found, each with its source.",
  },
  pixel: {
    name: "Pixel",
    idle: "Builds a small website.",
    title: "Ori asked Pixel",
    task: "Build a one-page price comparison",
    workingLine: "Working on it…",
    done: "Page built and published: class-prices, version 1.",
    stopped: "Stopped. Nothing was published.",
  },
  /* Pixel's helper: Pixel asks Pena for the words at the top of the page */
  quill: {
    name: "Pena",
    idle: "Writes in your voice.",
    task: "Write two lines for the top of the page",
    done: "Two lines for the page, written.",
  },
  others: [{ who: "juno", name: "Iza", preview: "Plans the next steps.", time: "Mon" }],
  leadDone: "Answered: the page is live.",
  approval: {
    status: "Needs your OK",
    action: "Publish page",
    summary:
      "Version 1 of class-prices goes live at 127.0.0.1:4430/studio/class-prices, visible only to you.",
    allow: "Allow",
    deny: "Not now",
    yes: "You said yes",
    yesNote: "Done as asked.",
    no: "You said no",
    noNote: "Nothing was published.",
  },
  denied: "OK. The page stays a draft that only you can open. Tell me when you want it live.",
  answer:
    "Done. The page is live: three studios, three prices, each with its source. The cheapest beginner class is $45.",
  receipt: "Worked 4 min · 9 steps",
  cost: "about $0.31",
  time: "14:06",
  /* what the line under the app says: playing, or stopped because you took over */
  hint: "Click an agent or a place to look around. The job stops where it needs you.",
  taken: "Stopped where the job needs you. Answer it, or look around.",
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

/** A chat with one agent of the team, as it stands. Each is short and about the same studio. */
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
      { from: "you", text: "Which of the three studios is closest to us?" },
      {
        from: "agent",
        text: "Clay Room, 1.2 km by road. Mud & Fire is 3.4 km and Kiln Street is 5 km. Distances are from the map, read today.",
      },
      { from: "you", text: "Does Clay Room list a price for a second class?" },
      {
        from: "agent",
        text: "No. Its site lists the beginner class at $45 and nothing after it. I did not guess one.",
      },
    ],
    files: [
      { name: "class-prices.csv", size: "1 KB" },
      { name: "sources.md", size: "2 KB" },
    ],
  },
  pixel: {
    sub: "Builds a small website.",
    composer: "Message Pixel",
    lines: [
      { from: "you", text: "Make the opening hours page easier to read on a phone." },
      {
        from: "agent",
        text: "Done as a draft: opening-hours, version 3. One column, larger type, today's hours first. It is not live. Publishing waits for your OK.",
      },
    ],
  },
  quill: {
    sub: "Writes in your voice.",
    composer: "Message Pena",
    lines: [
      { from: "you", text: "Two lines for the door: we are closed on Monday for a kiln repair." },
      {
        from: "agent",
        text: "Closed Monday: the kiln is being repaired. Back on Tuesday at 10:00, classes as planned.",
      },
      { from: "you", text: "Shorter." },
      { from: "agent", text: "Closed Monday for a kiln repair. Open again Tuesday at 10:00." },
    ],
  },
  juno: {
    sub: "Plans the next steps.",
    composer: "Message Iza",
    lines: [
      { from: "you", text: "Plan the autumn classes. We start on September 1." },
      {
        from: "agent",
        text: "Three steps before the first class. The clay supplier needs a week, so that order cannot slip.",
      },
    ],
    diagram: {
      label:
        "Set prices by Friday, then open booking on the 18th, then order clay by the 25th, then the first class on September 1.",
      steps: [
        ["Set prices", "by Friday"],
        ["Open booking", "on the 18th"],
        ["Order clay", "by the 25th"],
        ["First class", "September 1"],
      ],
      code: [
        "flowchart LR",
        "  A[Set prices by Friday] --> B[Open booking on the 18th]",
        "  B --> C[Order clay by the 25th]",
        "  C --> D([First class, September 1])",
      ].join("\n"),
    },
    files: [{ name: "autumn-plan.md", size: "3 KB" }],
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
  ask: "Ori asks: version 1 of class-prices, visible only to you.",
  forLead: "For Ori:",
  words: { needs: "Needs you", working: "Working" },
} as const;

/* ------------------------------------------------------------------ */
/* Overview: the team, as a chart and as a list                        */
/* ------------------------------------------------------------------ */

export type FolderId = "studio-site" | "class-plans";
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
 * The team of this page's made-up studio: who can ask whom (the chart), which folder each works
 * in, and what the team can reach. The lines are this studio's own: the catalog suggests only the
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
    { who: "pixel", role: "Pages", folder: "studio-site" },
    { who: "juno", role: "Planning", folder: "class-plans" },
    { who: "quill", role: "Writing", folder: "studio-site" },
  ] satisfies OfficeMember[],
  /* who can ask whom, top down */
  edges: [
    ["polvo", "scout"],
    ["polvo", "pixel"],
    ["polvo", "juno"],
    ["pixel", "quill"],
  ] satisfies [OfficeWho, OfficeWho][],
  folders: [
    { id: "studio-site", name: "studio-site", uses: ["pixel", "quill", "polvo"] },
    { id: "class-plans", name: "class-plans", uses: ["juno"] },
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
      { name: "class-prices", line: "Version 1 · built by Pixel" },
      { name: "opening-hours", line: "Version 3 · built by Pixel", draft: true },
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
/* Team: the org picture                                               */
/* ------------------------------------------------------------------ */

export type OrgStepId = "rest" | "ask" | "handoff" | "work" | "report" | "answer" | "hold";

export const ORG_STEPS: readonly { id: OrgStepId; seconds: number }[] = [
  { id: "rest", seconds: 1.4 },
  { id: "ask", seconds: 1.2 },
  { id: "handoff", seconds: 1.3 },
  { id: "work", seconds: 2.6 },
  { id: "report", seconds: 1.3 },
  { id: "answer", seconds: 1.2 },
  { id: "hold", seconds: 2.2 },
];

export const TEAM = {
  eyebrow: "The team",
  heading: "You talk to Ori. Ori hands the work to its team.",
  body: [
    "Behind Ori is a small team, and each agent does one kind of work. Ori works out who should do what, hands each part over, and brings the results back to you.",
    "Every hand-off is printed in the chat: who was asked, what for, and what came back. You choose who is on the team, and you can chat with any of them directly.",
  ],
  you: "You",
  lead: "Ori",
  beats: [
    { label: "You ask", from: "ask" },
    { label: "Ori hands off", from: "handoff" },
    { label: "They work", from: "work" },
    { label: "Results come back", from: "report" },
    { label: "Ori answers", from: "answer" },
  ],
  /* Names are the bundled team's own. `role` is their job in one word, printed under the name. */
  agents: [
    { id: "scout", name: "Mila", role: "Research" },
    { id: "pixel", name: "Pixel", role: "Pages" },
    { id: "quill", name: "Pena", role: "Writing" },
    { id: "juno", name: "Iza", role: "Planning" },
  ],
  caption:
    "You at the top, Ori under you, four agents under Ori. Work travels down the lines and results come back up.",
} as const;

/* ------------------------------------------------------------------ */
/* Your OK                                                             */
/* ------------------------------------------------------------------ */

export const OK = {
  eyebrow: "Your OK",
  state: "needs" as PolvoExpression,
  stateLabel: "Needs you",
  says: "This one is your call.",
  heading: "Nothing goes out without your OK.",
  body: [
    "Publishing a page, opening a pull request, posting to Slack, running a command you haven't allowed yet: the work waits for you.",
    "The card says exactly what will happen, with the facts under it. There is no mascot on it, on purpose. If you don't answer in time, the answer is no.",
  ],
} as const;

/* ------------------------------------------------------------------ */
/* The loop                                                            */
/* ------------------------------------------------------------------ */

export type LoopIcon = "research" | "plan" | "build" | "review" | "learn";

export interface LoopStage {
  id: string;
  label: string;
  text: string;
  /** A gate is a place where nothing moves until the owner says yes. */
  gate: boolean;
  icon?: LoopIcon;
  /** What Polvo shows while the loop is at this stage. */
  state: PolvoExpression;
}

export const LOOP: {
  eyebrow: string;
  heading: string;
  lede: string;
  gateWaiting: string;
  caption: string;
  stages: readonly LoopStage[];
} = {
  eyebrow: "How a job runs",
  heading: "Every job runs the same loop.",
  lede: "Five steps, and two places where nothing moves until you say yes.",
  gateWaiting: "Waiting for you",
  caption:
    "A loop of five steps: research, planning, building, reviewing, learning. You confirm twice: after planning and after reviewing.",
  stages: [
    {
      id: "research",
      label: "Research",
      text: "Mila looks things up and says where each fact came from.",
      gate: false,
      icon: "research",
      state: "working",
    },
    {
      id: "planning",
      label: "Planning",
      text: "Iza breaks the goal into small steps and says what comes first.",
      gate: false,
      icon: "plan",
      state: "thinking",
    },
    {
      id: "confirm-plan",
      label: "You confirm",
      text: "You read the plan and say yes, or change it.",
      gate: true,
      state: "needs",
    },
    {
      id: "building",
      label: "Building",
      text: "The right agent does the work: Pixel a page, Pena the words, Ayan the code.",
      gate: false,
      icon: "build",
      state: "working",
    },
    {
      id: "reviewing",
      label: "Reviewing",
      text: "Vero checks a change and says plainly what is wrong.",
      gate: false,
      icon: "review",
      state: "thinking",
    },
    {
      id: "confirm-result",
      label: "You confirm",
      text: "Publishing, sending and pull requests wait for your OK.",
      gate: true,
      state: "needs",
    },
    {
      id: "learning",
      label: "Learning",
      text: "Agents keep notes on what they learned and reread them next time.",
      gate: false,
      icon: "learn",
      state: "happy",
    },
  ],
};

/* ------------------------------------------------------------------ */
/* Receipts and limits                                                 */
/* ------------------------------------------------------------------ */

export const BILL = {
  eyebrow: "The bill",
  state: "done" as PolvoExpression,
  stateLabel: "Done",
  says: "Done. Here's what it took.",
  heading: "Done comes with a receipt. At your limit, the work stops.",
  body: [
    "Every answer, Ori's or a teammate's, ends with one line: how long the work took and how many steps. Open it to see each step and what the job cost. A cost that is an estimate says so.",
    "You set the limits: everything together per month, a single job, and one per agent if you want it. At a limit the agent pauses and asks in its chat. Nothing is lost.",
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
  heading: "Your polvo, in your pocket.",
  body: [
    "polvo is a web app you can add to your phone's home screen. It opens your own polvo: the phone reaches the computer it runs on, over your home network or your own private tunnel.",
    "There is no app store in between. Ask for something on the bus, and answer an approval from wherever your phone can reach home.",
  ],
  mock: {
    title: "Pena",
    idle: "Writes in your voice.",
    working: "Writing…",
    needs: "Needs your OK",
    you: "Tell the studio channel the new class prices page is up.",
    draft: "Here's the post. It goes out when you say so.",
    approval: {
      status: "Needs your OK",
      action: "Post to #studio on Slack",
      message: "The new class prices page is up. Three studios compared, sources included.",
      facts: [["Where", "#studio"]],
      allow: "Allow",
      deny: "Not now",
      yes: "You said yes",
      yesNote: "Done as asked.",
    },
    posted: "Posted to #studio.",
    composer: "Message Pena",
    time: "9:41",
  },
  caption:
    "The same app on a phone: you ask Pena to post to Slack, read the exact message on the approval card, and allow it.",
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
  heading: "Add what the work needs: apps, agents and skills.",
  lede: "They are in the app today, under Plugins and Marketplace, unless one says Soon. An app is switched on per space, with your own keys. Anything that sends something outside asks you first.",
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
  state: "talking" as PolvoExpression,
  stateLabel: "Reporting",
  says: "Every weekday at eight. No need to ask.",
  heading: "Some work starts by itself.",
  body: [
    "An automation runs on a schedule, or when you press Run. It reports in your chats like any other work, and it can stop and wait for your OK.",
    "A few come ready-made. Each one is a switch: on or off.",
  ],
} as const;

/** What the still mocks show. Made-up jobs, told in the app's own words. */
export const MOCK = {
  tag: "The screens on this page are drawn from the app's real components, in the new look. The jobs are made up.",
  lead: "Ori",
  approval: {
    status: "Needs your OK",
    title: "Needs your OK: Publish page",
    summary:
      "Version 1 of class-prices goes live at 127.0.0.1:4430/studio/class-prices, visible only to you.",
    facts: [
      ["Page", "class-prices"],
      ["Address", "127.0.0.1:4430/studio/class-prices"],
      ["Version", "1"],
      ["Size", "48 KB"],
      ["Who can see it", "Only you, signed in to polvo, on your network."],
    ],
    allow: "Allow",
    deny: "Not now",
    note: "Waits for you until 14:30. After that the answer is no.",
    caption:
      "The approval card for publishing a page. Plain on purpose: what goes live, where, who can see it. The button that lets it happen is ink, not sky.",
  },
  inbox: {
    title: "Chats",
    rows: [
      { who: "polvo", name: "Ori", preview: "Needs your OK", time: "14:02", kind: "needs" },
      { who: "pixel", name: "Pixel", preview: "Working…", time: "14:02", kind: "working" },
      {
        who: "scout",
        name: "Mila",
        preview: "Three prices found, each with its source.",
        time: "13:58",
        kind: "done",
      },
      {
        who: "quill",
        name: "Pena",
        preview: "Couldn't finish. Open to see why.",
        time: "Tue",
        kind: "failed",
      },
    ],
    caption:
      "The chat list shows who needs you. Lime marks the one waiting for your OK. Everything else can wait.",
  },
  receipt: {
    title: "Pixel",
    sub: "Helping Ori",
    answer:
      "The page is live: three studios, three prices, each with its source. The cheapest beginner class is $45.",
    line: "Worked 3 min · 7 steps",
    time: "14:06",
    steps: [
      "Using its skill: Build a page",
      "Looking at what a page can be built from",
      "Starting the site",
      "Writing Home.tsx",
      "Building the site",
      "Deploying the page",
      "Asking to put the page live",
    ],
    facts: "Took 3 min · 12 rounds · about $0.31",
    caption:
      "The foot of an answer, opened: each step in plain words, then time, rounds and cost. “About” marks an estimate.",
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
      said: "Three things for today: answer the kiln supplier, price the autumn classes, and one page is waiting for your OK.",
      note: "On schedule · took 38s",
      link: "See what it did",
    },
    caption:
      "Three ready-made automations, one switched on, and this morning's run as it appears in the chat.",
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
      body: "This task reached the most you allow one task to spend, so it stopped.",
      note: "Nothing is lost. Continue picks up where it stopped, with a fresh allowance.",
      go: "Continue",
      change: "Change the limit",
      caption: "A job that reached its limit, waiting in the chat. Nothing runs until you say so.",
    },
    caption:
      "Settings, Budget: this month's spend against your limit, who spent it, and the three limits.",
  },
  onboard: {
    hello: "Hi, I'm Polvo!",
    line: "Your own team of AI agents, running on this computer.",
    go: "Let's start",
    time: "About a minute",
    caption: "The first screen of setup.",
  },
} as const;

export const YOURS = {
  eyebrow: "Yours",
  heading: "It runs on your computer, with the AI you already use.",
  lede: "polvo is an app you run yourself. No account on someone else's server. Self-host today; managed hosting is coming.",
  points: [
    {
      title: "Your computer",
      text: "The app, your chats and your account live on the machine you run it on.",
    },
    {
      title: "Your own AI login",
      text: "Agents work through a program you already have, like Claude Code or Cursor, signed in as you. polvo only looks for it; it never installs one.",
    },
    {
      title: "No surprises about where words go",
      text: "What you ask an agent is sent to that program's AI service, the same as when you use the program yourself.",
    },
    {
      title: "Yours to delete",
      text: "Delete a space, or your whole account, from Settings.",
    },
  ],
} as const;

export const START = {
  eyebrow: "Set up",
  heading: "About a minute to set up.",
  lede: "Setup is a short conversation, not a form to study.",
  steps: [
    "Say who you are. Your account stays on this computer.",
    "Meet your main agent: give it a name, a face, and a way of talking.",
    "Pick who is on its team.",
    "Name your first space.",
    "polvo checks which AI programs are on this computer.",
  ],
} as const;

export const LIMITS = {
  eyebrow: "Limits",
  heading: "What it can't do yet.",
  lede: "Better you read it here than find out later.",
  says: "Couldn't do these. Not yet.",
  items: [
    {
      title: "One owner.",
      text: "One person per install. There are no shared accounts for a team of people.",
    },
    {
      title: "Published pages are private.",
      text: "A page an agent publishes is visible only to you, signed in, on your network.",
    },
    {
      title: "Google Workspace isn't connected.",
      text: "Slack is the first connection. Google Workspace comes next.",
    },
    {
      title: "Getting started takes a terminal.",
      text: "The AI program the agents work through has to be installed and signed in on your computer first.",
    },
    {
      title: "Agents get things wrong.",
      text: "That is why work shows its steps, and why publishing and sending wait for you.",
    },
  ],
} as const;

export const FAQ_SECTION = {
  eyebrow: "Questions",
  heading: "Short answers.",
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

export const CLOSING = {
  says: "Ready when you are.",
  heading: "Give Ori a job.",
  text: "Join the waitlist. We will write when your spot opens.",
} as const;

export const FOOTER = {
  line: "polvo, by polvera.",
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
  pages: { "/terms": "Terms of Use", "/privacy": "Privacy Policy" } as Readonly<Record<string, string>>,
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
  eyebrow: "Waitlist",
  heading: "Get your own small team of AI agents.",
  pitch: [
    "One chat with your main agent, and a team behind it that asks before anything goes out.",
    "A minute of questions, so we invite the right people first.",
  ],
  polvo: "Ori, Polvo's main agent",
  team: "Ori and the team: Mila, Pixel, Pena and Iza",
  progress: (step: number, total: number) => `${step} of ${total}`,
  continue: "Continue",
  next: "Next",
  back: "Back",
  skip: "Skip",
  optional: "optional",
  finish: "Join the waitlist",
  emailInvalid: "Enter an email address, like you@example.com.",
  termsRequired: "Tick this to join. The Terms and the Privacy policy say what we keep and why.",
  failed: "That didn't save. Check your connection and try again.",
  alreadyJoined: "You're already on the waitlist. We'll be in touch.",
  tooMany: "Too many tries from here. Wait a minute and try again.",
  refused: "We could not save this. Try again later.",
  expired: "That took a while, so the form started over. Your answers are still here: press Continue.",
  /** Link words for the pages a question points at, by path. */
  pages: LEGAL.pages,
  doneSays: "You're on the list.",
  doneHeading: "Thanks. We'll write when your spot opens.",
  doneText: (email: string) => `One email to ${email}, nothing else unless you asked for it.`,
  home: "Back to the home page",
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
    "What you type here goes to the polvo forms server, and only there. With it go a few things the page notes without asking: the page that sent you here, any campaign tags in the link, which button brought you, and your browser's language.",
} as const;
