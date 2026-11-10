/*
 * Every word on the landing page lives here, so it can be reviewed in one place.
 *
 * Rules: say only what the app does today. No testimonials, logos, user counts, benchmarks or
 * prices. Say what is not settled. The story headings are in Polvo's voice; everything a person
 * has to rely on (approvals, limits, the "yours" and "limits" sections) is in plain third person.
 * Words inside a mock are the app's own words wherever the app has them.
 */
import type { PolvoExpression } from "@polvo/ui";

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

export const OPEN_APP = {
  label: "Open the app",
  note: "Opens the copy of polvo running on this computer.",
} as const;

export const NAV_LINKS = [
  { label: "How it works", href: "#story" },
  { label: "Yours", href: "#yours" },
  { label: "Set up", href: "#start" },
  { label: "Limits", href: "#limits" },
  { label: "Questions", href: "#faq" },
] as const;

export const HERO = {
  eyebrow: "In development · runs on your own computer",
  greeting: "Hi, I'm Polvo!",
  pitch: "One chat with me, a small team of AI agents behind it, all running on your own computer.",
  promises: [
    "You set the spending limits",
    "I ask before I publish or send",
    "It runs on your computer",
  ],
  secondary: { label: "See how it works", href: "#story" },
  again: "Say hello again",
} as const;

export const STORY = {
  eyebrow: "How it works",
  heading: "One job, from hello to done.",
  lede: "Watch Polvo's face. Each state it shows here is a state the work is really in: thinking, working, waiting on you, done, resting.",
  stageLabel: "Polvo is",
} as const;

export interface Chapter {
  id: string;
  /** The state Polvo shows while this chapter is on screen. */
  state: PolvoExpression;
  /** That state in one word, printed next to Polvo. */
  stateLabel: string;
  /** What Polvo says as the chapter arrives. */
  says: string;
  heading: string;
  body: readonly string[];
}

export const CHAPTERS: readonly Chapter[] = [
  {
    id: "job",
    state: "thinking",
    stateLabel: "Thinking",
    says: "Let me work out who does what.",
    heading: "You tell me the job.",
    body: [
      "One chat, plain words, the way you'd message a teammate. I'm your main agent: I answer simple things myself and work out who should do the rest.",
    ],
  },
  {
    id: "team",
    state: "working",
    stateLabel: "Working",
    says: "Scout finds the prices. Pixel builds the page.",
    heading: "I hand parts of it to my team.",
    body: [
      "Behind me is a small team, and each agent does one kind of work. Every hand-off is printed in the chat: who was asked, what for, and what came back.",
      "Open a hand-off to read that agent's work, step by step.",
    ],
  },
  {
    id: "ok",
    state: "needs",
    stateLabel: "Needs you",
    says: "This one is your call.",
    heading: "I stop and ask before it goes live.",
    body: [
      "Publishing a page, opening a pull request, sending something through a plugin, running a command you haven't allowed yet: the work waits for you.",
      "The card says exactly what will happen, with the facts under it. There is no mascot on it, on purpose. If you don't answer in time, the answer is no.",
    ],
  },
  {
    id: "done",
    state: "done",
    stateLabel: "Done",
    says: "Done. Here's what it took.",
    heading: "Done comes with a receipt.",
    body: [
      "Every answer, mine or a teammate's, ends with one line: how long the work took and how many steps. Open it to see each step and what the job cost. A cost that is an estimate says so.",
      "If one of us couldn't finish, the chat says that too, and you can try again.",
    ],
  },
  {
    id: "routines",
    state: "talking",
    stateLabel: "Reporting",
    says: "Every weekday at eight. No need to ask.",
    heading: "Some work starts by itself.",
    body: [
      "An automation runs on a schedule, or when you press Run. It reports in your chats like any other work, and it can stop and wait for your OK.",
      "A few come ready-made. Each one is a switch: on or off.",
    ],
  },
  {
    id: "budget",
    state: "sleeping",
    stateLabel: "Resting",
    says: "Limit reached. I'll wait here.",
    heading: "At your limit, I stop.",
    body: [
      "You set the limits: everything together per month, a single job, and one per agent if you want it. At a limit the agent pauses and asks in its chat. You let it carry on or leave it stopped. Nothing is lost.",
      "Settings shows what was spent this month, and who spent it.",
    ],
  },
];

/** The agents named in the story. Names and jobs are the bundled team's own. */
export const TEAM = {
  note: "You choose who is on the team, and you can chat with any of them directly.",
  agents: [
    { id: "scout", name: "Scout", job: "Looks things up and answers in one page, with sources." },
    { id: "pixel", name: "Pixel", job: "Builds a small website and asks you before it goes live." },
    { id: "quill", name: "Quill", job: "Writes posts, emails, docs and changelogs in your voice." },
    { id: "juno", name: "Juno", job: "Breaks a goal into small steps and says what to do first." },
  ],
} as const;

/** What the mocks show. One made-up job, told in the app's own words. */
export const MOCK = {
  tag: "Drawn from the app's real screens, in the new look. Made-up job.",
  thread: {
    title: "Polvo",
    you: "Find out what the three pottery studios near us charge for a beginner class. Make it a page I can keep open.",
    thinking: "Thinking…",
    plan: "On it. Scout looks up the prices and Pixel builds the page. I'll come back when it's ready, or if I need you.",
    waiting: "Waiting for Pixel",
    handoffs: [
      {
        helper: "scout",
        title: "Polvo asked Scout",
        task: "Look up the beginner class price at three studios",
        status: "Three prices found, each with its source.",
        state: "done",
      },
      {
        helper: "pixel",
        title: "Polvo asked Pixel",
        task: "Build a one-page price comparison",
        status: "Working on it…",
        state: "working",
      },
    ],
    composer: "Message Polvo",
    captionJob:
      "The chat with your main agent. Your messages sit in a bubble; Polvo's are printed on the page.",
    captionTeam:
      "A hand-off in the chat: who was asked, the task, and what came back. Scout is done, Pixel is still working.",
  },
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
      { who: "polvo", name: "Polvo", preview: "Needs your OK", time: "14:02", kind: "needs" },
      { who: "pixel", name: "Pixel", preview: "Working…", time: "14:02", kind: "working" },
      {
        who: "scout",
        name: "Scout",
        preview: "Three prices found, each with its source.",
        time: "13:58",
        kind: "done",
      },
      {
        who: "quill",
        name: "Quill",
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
    sub: "Helping Polvo",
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
        what: "Juno posts what to focus on today.",
        enabled: true,
      },
      {
        name: "Friday changelog",
        when: "Every Friday at 16:00",
        what: "Quill writes up what changed this week.",
        enabled: false,
      },
      {
        name: "Weekly memory tidy-up",
        when: "Every Sunday at 18:00",
        what: "Juno merges and trims its memory notes.",
        enabled: false,
      },
    ],
    run: {
      who: "juno",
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
      { who: "polvo", name: "Polvo", amount: "$5.10" },
      { who: "scout", name: "Scout", amount: "$3.85" },
      { who: "pixel", name: "Pixel", amount: "$2.60" },
      { who: "juno", name: "Juno", amount: "$0.85" },
    ],
    limitsTitle: "Where agents stop and ask",
    limits: [
      ["Whole space, per month", "$40.00"],
      ["A single job", "$2.00"],
      ["Scout, per month", "$10.00"],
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
  lede: "polvo is an app you run yourself. There is no hosted version, and no account on someone else's server.",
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
      title: "It isn't released.",
      text: "polvo is in development. There is nothing to download or sign up for on this page. The button opens a copy you run yourself.",
    },
    {
      title: "One owner.",
      text: "One person per install. There are no shared accounts for a team of people.",
    },
    {
      title: "Published pages are private.",
      text: "A page an agent publishes is visible only to you, signed in, on your network.",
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
      question: "Is Polvo a chatbot?",
      answer:
        "It is one chat that leads a team. You talk to your main agent. It answers simple things itself and hands the rest to agents that each do one kind of work, then reports back in plain words.",
    },
    {
      question: "What does it ask me about?",
      answer:
        "Publishing a page, opening a pull request, sending something through a plugin, and tools you haven't allowed yet, such as running a command or reading a file outside its folder.\n\nFor a tool you can answer Always allow. Publishing and pull requests ask every time.",
    },
    {
      question: "What does it cost?",
      answer:
        "polvo has no price: it isn't released. The agents' work runs through your own AI program and its plan. polvo shows what each job cost and stops at the limits you set.",
    },
    {
      question: "Where does my data go?",
      answer:
        "The app and its data stay on your computer. What you ask an agent goes to the AI program you chose, under your own login, the same as when you use that program directly.",
    },
    {
      question: "Can I change the agents?",
      answer:
        "Yes. You name your main agent, pick its face and how it talks, and choose who is on its team.",
    },
    {
      question: "Is Polvo always the name?",
      answer:
        "Polvo is who greets you here. Your main agent takes whatever name you give it during setup.",
    },
  ],
} as const;

export const CLOSING = {
  says: "Ready when you are.",
  heading: "Give Polvo a job.",
  text: "The first time, it opens on setup. After that, on your chats.",
} as const;

export const FOOTER = {
  line: "polvo, by polvera. In development, not released.",
  privacy: "This page collects nothing and sends nothing.",
} as const;

export const CONTROLS = {
  theme: "Theme",
  light: "Light",
  dark: "Dark",
  pause: "Pause motion",
  play: "Play motion",
  skip: "Skip to content",
  home: "polvo. Back to top.",
} as const;
