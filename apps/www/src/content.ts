/*
 * Every word on the landing page that makes a claim about the product lives here, so it can be
 * reviewed in one place. Rules: describe polvo as designed, never as shipped. No testimonials,
 * logos, user counts, benchmarks or prices. Say what is not settled.
 */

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
} as const;

export const NAV_LINKS = [
  { label: "Machine", href: "#machine" },
  { label: "Team", href: "#team" },
  { label: "Routines", href: "#routines" },
  { label: "Pages", href: "#pages" },
  { label: "Yours", href: "#yours" },
  { label: "Limits", href: "#limits" },
] as const;

export const HERO = {
  eyebrow: "polvo, by polvera. In development. Runs on your own machine.",
  heading: "You plan. They do the work.",
  subheading:
    "polvo is a small chat app for running your companies with a team of agents. You define the work and make the calls. The agents carry it out and show you every step.",
  hostCaption:
    "polvera hosts this page. The agents further down are plain octopuses: no hat, no glasses.",
} as const;

export const CHAT = {
  eyebrow: "01 The metaphor",
  heading: "Message an agent like a teammate.",
  intro:
    "Pick an agent, write what you want, read the reply as it streams in. The work is shown, not summarised: steps, diffs, files and requests for your approval.",
  caption: "fig. 1  A drawn session, not a screenshot. The app is still being built.",
  points: [
    {
      title: "Its own worktree",
      text: "Every chat session works in its own git worktree of a workspace, which is a repo. Nothing lands until you accept it.",
    },
    {
      title: "Routed once, in the open",
      text: "A cheap router model reads your first prompt and picks the harness and the model. The choice is pinned to the session and stays visible.",
    },
    {
      title: "Work you can read",
      text: "Steps, diffs and files arrive as they happen. When an agent needs your say, it stops and asks.",
    },
  ],
} as const;

/** The drawn session in fig. 1. Illustrative: names, paths and wording are examples. */
export const CHAT_MOCK = {
  space: "polvera",
  workspace: "brand-engine",
  branch: "agent/zine-footer-links",
  routing: "Claude Code, picked by the router, pinned",
  agent: { name: "Ada", job: "implementer", seed: "ada" },
  prompt: "The footer links on the zine page 404. Find out why and fix them.",
  steps: [
    { verb: "read", detail: "site/zine/footer.html" },
    { verb: "ran", detail: "link check: 3 broken" },
    { verb: "edit", detail: "site/zine/footer.html" },
    { verb: "ran", detail: "link check: 0 broken" },
  ],
  diffFile: "site/zine/footer.html",
  diff: [
    { sign: "-", line: '<a href="/zine/issue-01">Issue 01</a>' },
    { sign: "+", line: '<a href="/zine/01/">Issue 01</a>' },
  ],
  reply:
    "Three links still pointed at the old issue paths. I changed them and the link check passes. Nothing is on your branch yet.",
  approval: "Waiting for you: accept 1 changed file into main?",
  approvalChoices: ["Accept", "Discard"],
} as const;

export const MACHINE = {
  eyebrow: "02 The exact diagram",
  heading: "No magic. Here's the machine.",
  intro:
    "polvo is not another agent. It never runs the model loop. It wraps the harnesses you already use, Claude Code and Cursor CLI in v1, and owns what surrounds the loop.",
  caption: "fig. 2  One message, start to finish. Each A is a point where the app waits for you.",
  steps: [
    "You write to an agent in the chat.",
    "On the first prompt, a cheap router model picks the harness and the model. The choice is pinned to the session.",
    "The harness, Claude Code or Cursor CLI, runs the model loop inside the session's own worktree, on a branch named agent/<slug>.",
    "Its events stream back into the chat: steps, diffs, files, approval requests.",
    "When the harness calls a tool, the call goes through the app. That is where access is checked and where secrets are kept out of the model's context.",
    "Two things wait for you: changes landing on your branch, and anything published or sent.",
  ],
  ownsTitle: "What the app owns",
  owns: [
    "who the agents are",
    "what they may touch",
    "how they hand work to each other",
    "when they run",
    "where their output is published",
  ],
  note: "tl;dr: it never runs the loop. it runs everything around it.",
} as const;

export interface TeamAgent {
  name: string;
  seed: string;
  job: string;
  text: string;
  skills: readonly string[];
}

/** An example team. Names, jobs and skills are placeholders drawn from our own working setup. */
export const AGENTS: readonly TeamAgent[] = [
  {
    name: "Nova",
    seed: "nova",
    job: "planner",
    text: "Turns a request into steps and decides who does which.",
    skills: ["plan", "delegate"],
  },
  {
    name: "Kepler",
    seed: "kepler",
    job: "analyst",
    text: "Pins down what is being asked and how you will know it is done.",
    skills: ["requirements"],
  },
  {
    name: "Turing",
    seed: "turing",
    job: "architect",
    text: "Weighs the design options and names the trade-offs.",
    skills: ["design review"],
  },
  {
    name: "Ada",
    seed: "ada",
    job: "implementer",
    text: "Writes the code and the tests, inside the session's worktree.",
    skills: ["tests first", "atomic commits"],
  },
  {
    name: "Nebula",
    seed: "nebula",
    job: "reviewer",
    text: "Checks the work against what was asked, before you read it.",
    skills: ["qa", "security review"],
  },
  {
    name: "Rosetta",
    seed: "rosetta",
    job: "writer",
    text: "Writes the docs and the changelog once the work holds up.",
    skills: ["docs"],
  },
];

export const TEAM = {
  eyebrow: "03 The team",
  heading: "A team you write yourself.",
  intro:
    "An agent is a name, a job, instructions, a set of skills and an octopus avatar grown from a seed. A skill is a reusable set of instructions that any agent can carry.",
  caption:
    "fig. 3  An example team. polvo is planned to bundle agents and skills from the setup we work with ourselves. All of it is yours to rewrite.",
} as const;

export const DELEGATION = {
  eyebrow: "04 Delegation",
  heading: "Handoffs run along lines you draw.",
  intro:
    "You decide who may hand work to whom. A handoff goes through the app, so it works across harnesses and shows up in the transcript.",
  handoffs: [
    { from: "nova", to: "kepler" },
    { from: "nova", to: "ada" },
    { from: "ada", to: "nebula" },
    { from: "nebula", to: "rosetta" },
  ],
  caption:
    "fig. 4  Four lines someone drew. Nova may hand work to Kepler and Ada. Ada may not hand work back to Nova: nobody drew that line.",
  crossHarness:
    "Nova's session might run in Claude Code and Ada's in Cursor CLI. The handoff still works, because it goes through the app and not through either harness.",
  accessOuter: "what the parent may touch",
  accessInner: "what the child may touch",
  accessCaption: "fig. 5  A child never gets more access than its parent.",
} as const;

export const ROUTINES = {
  eyebrow: "05 Automations",
  heading: "Routines: work that starts without you.",
  intro:
    "An automation is a simple node workflow of triggers and actions. A routine is an automation you have installed and switched on.",
  flow: [
    { kind: "trigger", text: "Every weekday, 07:00" },
    { kind: "action", text: "Research: gather what changed overnight" },
    { kind: "action", text: "Agent: write the digest" },
    { kind: "approval", text: "Wait for your approval" },
    { kind: "action", text: "Slack: post the digest" },
  ],
  caption:
    "fig. 6  An example routine: a morning research digest. The node types shown are examples. The v1 set is not settled.",
} as const;

export const PAGES = {
  eyebrow: "06 Pages",
  heading: "Agents publish. Privately, by default.",
  intro:
    "An agent can build a small site or a report. It is published on your own network by default, and you can roll it back.",
  deploys: [
    { id: "deploy/3f9a1c", state: "older" },
    { id: "deploy/8b20e4", state: "previous" },
    { id: "deploy/c41d77", state: "live" },
  ],
  caption:
    "fig. 7  Each publish is its own deploy and is never overwritten. Going live moves one pointer. Rolling back moves it again.",
  points: [
    {
      title: "Private first",
      text: "By default a page is served on your LAN or tailnet, not on the public internet.",
    },
    {
      title: "Built in the worktree",
      text: "The page is built inside the session's worktree, like any other work, and published only when you approve.",
    },
  ],
} as const;

export const PLUGINS = {
  eyebrow: "07 Plugins",
  heading: "Four plugins. All first-party.",
  intro:
    "Claude, Cursor, Slack and Research in v1, switched on per space. A space is a company. There is no third-party code.",
  items: [
    { name: "Claude", kind: "harness", text: "Wraps Claude Code." },
    { name: "Cursor", kind: "harness", text: "Wraps Cursor CLI." },
    {
      name: "Slack",
      kind: "channel + trigger",
      text: "Lets a Slack message reach an agent or start an automation.",
    },
    {
      name: "Research",
      kind: "actions + routine",
      text: "Research actions for automations, with a bundled routine and skills.",
    },
  ],
  caption: "fig. 8  The v1 list. Each one is switched on or off per space.",
} as const;

export const YOURS = {
  eyebrow: "08 The judgment",
  heading: "Delegate the syntax. Keep the judgment.",
  intro: "polvo runs on your own machine, and the decisions that matter stay with you.",
  points: [
    {
      title: "Your machine",
      text: "It runs on hardware you own. A homelab PC comes first.",
    },
    {
      title: "Secrets stay out",
      text: "Secrets never enter the model's context.",
    },
    {
      title: "A budget per agent",
      text: "Each agent has a budget, so a run cannot quietly spend past what you set.",
    },
    {
      title: "Nothing leaves unasked",
      text: "Nothing is published or sent without your approval.",
    },
  ],
} as const;

export const LIMITS = {
  eyebrow: "09 Where the metaphor breaks",
  heading: "Where “teammate” stops being true.",
  intro: "Every metaphor leaks. Here is where this one does, and what polvo is not.",
  items: [
    {
      title: "Teammates own outcomes. Agents don't.",
      text: "An agent can be wrong and sound sure. That is why each session gets its own worktree and why publishing waits for you. The outcome is still yours.",
    },
    {
      title: "It is not an agent harness.",
      text: "polvo never runs the model loop. If Claude Code or Cursor CLI cannot do a thing, polvo cannot make them.",
    },
    {
      title: "Control over the loop is coarse.",
      text: "The app can only watch and steer a wrapped harness through its event stream, its tools and its launch flags. It cannot reach inside a turn.",
    },
    {
      title: "One person, for now.",
      text: "v1 is for solo use: one owner across spaces. No teammates, no roles.",
    },
    {
      title: "Budgets may be estimates.",
      text: "We have not verified what Cursor CLI reports for cost. Where a harness reports nothing, a budget is our estimate.",
    },
    {
      title: "It is not released.",
      text: "polvo is in development and the name is a placeholder. Nothing on this page is something you can install today.",
    },
  ],
  openTitle: "Not settled yet",
  open: [
    "how the router behaves beyond the first prompt",
    "how a handoff is carried between two harnesses",
    "how plugins plug in",
    "what the avatars finally look like",
    "whether polvo could ever be offered hosted: it depends on what the harness licences allow, and we have not verified that",
  ],
} as const;

export const FAQ_ITEMS = [
  {
    question: "Is polvo another coding agent?",
    answer:
      "No. It does not run a model loop. It wraps Claude Code and Cursor CLI and manages what sits around them: agents, access, handoffs, schedules and publishing.",
  },
  {
    question: "Do I need Claude Code or Cursor?",
    answer:
      "Yes, at least one of them. v1 is designed to drive a harness that is installed on your own machine.",
  },
  {
    question: "Where does it run?",
    answer:
      "On your own machine. A homelab PC is the first target. Pages are published privately on your own network by default.",
  },
  {
    question: "Can my team use it?",
    answer:
      "Not in v1. It is built for one person running several companies. Teammates may come later.",
  },
  {
    question: "What stops an agent from doing damage?",
    answer:
      "Each session works in its own git worktree, so nothing lands until you accept it. Secrets never enter the model's context. Each agent has a budget. Nothing is published or sent without your approval.\n\nIt is still a wrapped harness, and control over it is coarse. Read the section on where it breaks.",
  },
  {
    question: "When can I use it, and what will it cost?",
    answer:
      "It is in development and not released. The development build runs on your own machine, and you set it up yourself on the first visit. There is no hosted version, no date, no price and no waitlist.",
  },
  {
    question: "Why is it called polvo?",
    answer:
      "It is a working name and may change. polvo is Portuguese for octopus. polvera is the teacher octopus who hosts this page.",
  },
] as const;

export const QUESTIONS = {
  eyebrow: "10 Questions",
  heading: "Questions worth asking.",
} as const;

export const STATUS = {
  heading: "In development. Try it on your own machine.",
  text: "There is no hosted sign-up and no waitlist. If polvo is running on this computer, open it: the first visit sets it up in about a minute, and your account stays on this machine.",
} as const;

export const FOOTER = {
  name: "polvo",
  tagline: "by polvera. A wizard who says there's no magic. Then shows you the machine.",
  year: 2026,
  legal: "polvo is a working name. In development, not released.",
} as const;
