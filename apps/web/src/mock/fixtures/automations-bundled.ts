import type { AutomationEdge, AutomationNode } from "@polvo/shared";

/**
 * The ready-made automations of @polvo/bundles (`content/automations/*.json`), as the plugin ships
 * them: agents written by key (`core/quill`), or `main` for the main agent. Generated from the
 * package by apps/web/test/automations-gen/catalog.mjs; the mock installs them the way `install`
 * does (switched off, with their source).
 */
export interface BundledEntry {
  key: string;
  version: number;
  name: string;
  summary: string;
  pitch: string;
  whenOn: string;
  agents: string[];
  graph: { nodes: AutomationNode[]; edges: AutomationEdge[] };
}

export const bundledAutomations: BundledEntry[] = [
  {
    key: "core/friday-changelog",
    version: 3,
    name: "Friday changelog",
    summary: "Every Friday your writer writes up what changed this week.",
    pitch:
      "A plain 'what is new' note drafted from the week's real changes, waiting for you to read and send.",
    whenOn:
      "Every Friday at 16:00, your writer reads this week's changes in its default workspace and drafts a short changelog in this routine's thread. It only drafts: it changes no file in the workspace, and you decide whether and where to send it. The writer needs a default workspace to see changes; without one it says so.",
    agents: ["core/quill"],
    graph: {
      nodes: [
        {
          id: "when",
          type: "core.schedule",
          label: "Fridays at 16:00",
          config: {
            at: "fri 16:00",
          },
          position: {
            x: 0,
            y: 0,
          },
          kind: "trigger",
        },
        {
          id: "draft",
          type: "core.prompt_agent",
          label: "Ask your writer",
          config: {
            agentId: "core/quill",
            prompt:
              'It is {{now}}. Draft a changelog of what changed in the workspace in the last 7 days, using the "Write a changelog" skill, for the people who use our work. If nothing changed, say exactly that in one line. If you cannot see a workspace, say so and stop. Show the draft in your reply only: do not edit, add or commit files, and do not send or publish anything.',
          },
          position: {
            x: 240,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "post",
          type: "core.send_message",
          label: "Post the draft",
          config: {
            text: "{{nodes.draft.output.text}}",
          },
          position: {
            x: 480,
            y: 0,
          },
          kind: "action",
        },
      ],
      edges: [
        {
          id: "e1",
          source: "when",
          target: "draft",
        },
        {
          id: "e2",
          source: "draft",
          target: "post",
        },
      ],
    },
  },
  {
    key: "core/hourly-work-loop",
    version: 6,
    name: "Work loop",
    summary:
      "Every hour your main agent starts the next issues on your GitHub board, when nothing else is running.",
    pitch:
      "Your main agent keeps the GitHub board moving: when the space is idle it starts the next few Ready issues as parallel work and readies a few a day.",
    whenOn:
      "Every hour it reads who is working, today's agent runs and what waits on you, and wakes your main agent in your own chat with it only when nobody is working, it is between 06:00 and 22:00 (your space's time zone), fewer than 8 children started today and fewer than 6 things wait on you. Your main agent reads your goals in work-loop.md in shared memory and your board with gh, tends stuck work, moves the next 3 to 5 Ready issues to In progress and starts one child each, readies Backlog issues, 3 a day unless your settings note says otherwise, and keeps a ledger in shared memory. Children open pull requests; you merge. It needs the GitHub plugin, your main agent with Can lead on and on its computer, a token with access to the board, and your goals: until you set goals with your main agent, a round it wakes starts nothing and answers in one line. The limits are its branch steps, where you can read and change them; if you change one, change the same number in its prompt too.",
    agents: [],
    graph: {
      nodes: [
        {
          id: "when",
          type: "core.schedule",
          label: "Every hour",
          config: {
            at: "every 1h",
          },
          position: {
            x: 0,
            y: 0,
          },
          kind: "trigger",
        },
        {
          id: "working",
          type: "core.read_agents_working",
          label: "Who is working now",
          config: {},
          position: {
            x: 240,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "runs",
          type: "core.read_agent_runs",
          label: "Today's agent runs",
          config: {},
          position: {
            x: 480,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "waiting",
          type: "core.read_waiting_on_owner",
          label: "What waits on you",
          config: {},
          position: {
            x: 720,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "idle",
          type: "core.branch",
          label: "Nobody working?",
          config: {
            left: "{{nodes.working.output.idle}}",
            op: "eq",
            right: "true",
          },
          position: {
            x: 960,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "from",
          type: "core.branch",
          label: "06:00 or later?",
          config: {
            left: "{{nodes.runs.output.localHour}}",
            op: "gt",
            right: "5",
          },
          position: {
            x: 1200,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "until",
          type: "core.branch",
          label: "Before 22:00?",
          config: {
            left: "{{nodes.runs.output.localHour}}",
            op: "lt",
            right: "22",
          },
          position: {
            x: 1440,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "cap",
          type: "core.branch",
          label: "Fewer than 8 children today?",
          config: {
            left: "{{nodes.runs.output.childrenStarted}}",
            op: "lt",
            right: "8",
          },
          position: {
            x: 1680,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "owner",
          type: "core.branch",
          label: "Fewer than 6 waiting on you?",
          config: {
            left: "{{nodes.waiting.output.count}}",
            op: "lt",
            right: "6",
          },
          position: {
            x: 1920,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "loop",
          type: "core.prompt_agent",
          label: "Ask your main agent",
          config: {
            agentId: "main",
            thread: "agent",
            notify: false,
            prompt:
              "Work loop, {{now}} (today is {{nodes.runs.output.localDate}}). Follow the \"Run the work loop\" skill. Your goals and settings are in `work-loop.md` in the shared memory folder; with no goals there, start nothing and answer in one line. This routine's limits: it wakes you only from 06:00 to 22:00, when nobody is working, while fewer than 8 children started today and fewer than 6 things wait on the owner. Children started today: {{nodes.runs.output.childrenStarted}} of 8; start no more than the rest this round, specs included. Waiting on the owner: {{nodes.waiting.output.count}}. Stuck children: {{nodes.working.output.childrenStuck}}. Tend stuck children first. Write today's ledger. Answer in at most 5 lines; a round that starts nothing answers in one.",
          },
          policy: {
            retries: 0,
            onFailure: "stop",
            timeoutMs: 3600000,
          },
          position: {
            x: 2160,
            y: 0,
          },
          kind: "action",
        },
      ],
      edges: [
        {
          id: "e1",
          source: "when",
          target: "working",
        },
        {
          id: "e2",
          source: "working",
          target: "runs",
        },
        {
          id: "e3",
          source: "runs",
          target: "waiting",
        },
        {
          id: "e4",
          source: "waiting",
          target: "idle",
        },
        {
          id: "e5",
          source: "idle",
          sourcePort: "true",
          target: "from",
        },
        {
          id: "e6",
          source: "from",
          sourcePort: "true",
          target: "until",
        },
        {
          id: "e7",
          source: "until",
          sourcePort: "true",
          target: "cap",
        },
        {
          id: "e8",
          source: "cap",
          sourcePort: "true",
          target: "owner",
        },
        {
          id: "e9",
          source: "owner",
          sourcePort: "true",
          target: "loop",
        },
      ],
    },
  },
  {
    key: "core/morning-brief",
    version: 4,
    name: "Morning brief",
    summary:
      "Every morning at 8 your main agent briefs you on your GitHub board in your chat with it.",
    pitch:
      "The board-driven morning note: today's priorities, what the work loop started, what waits on you and what is blocked, in your chat with your main agent.",
    whenOn:
      "Every day at 08:00 (your space's time zone) it reads who is working, today's agent runs and what waits on you, and wakes your main agent in your own chat with it, even when work is in flight; if you are typing to it then, it waits its turn. Your main agent reads your goals in work-loop.md in shared memory, the ledger, your board and its children and briefs you in one screen: 3 to 5 priorities for today, what started, the goals that look done, the issues readied, what waits on you, what is blocked, and one question. With no goals set yet, it opens by offering to set them with you. It starts and moves nothing. It needs the GitHub plugin and your main agent on its computer, with a token that can read the board. For a plain morning note without GitHub, use Morning summary.",
    agents: [],
    graph: {
      nodes: [
        {
          id: "when",
          type: "core.schedule",
          label: "Daily at 8",
          config: {
            at: "daily 08:00",
          },
          position: {
            x: 0,
            y: 0,
          },
          kind: "trigger",
        },
        {
          id: "working",
          type: "core.read_agents_working",
          label: "Who is working now",
          config: {},
          position: {
            x: 240,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "runs",
          type: "core.read_agent_runs",
          label: "Today's agent runs",
          config: {},
          position: {
            x: 480,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "waiting",
          type: "core.read_waiting_on_owner",
          label: "What waits on you",
          config: {},
          position: {
            x: 720,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "brief",
          type: "core.prompt_agent",
          label: "Ask your main agent",
          config: {
            agentId: "main",
            thread: "agent",
            notify: true,
            prompt:
              "Morning brief, {{now}} (today is {{nodes.runs.output.localDate}}). Follow the \"Run the work loop\" skill's brief (references/brief.md). Your goals and settings are in `work-loop.md` in the shared memory folder; with no goals there, open by offering to set them. Working now: {{nodes.working.output.runsActive}} runs, {{nodes.working.output.childrenWorking}} children; stuck: {{nodes.working.output.childrenStuck}}; children started today: {{nodes.runs.output.childrenStarted}}; waiting on me: {{nodes.waiting.output.count}}. Read today's and yesterday's ledger and the board. Start nothing in this turn.",
          },
          policy: {
            retries: 0,
            onFailure: "stop",
            timeoutMs: 7200000,
          },
          position: {
            x: 960,
            y: 0,
          },
          kind: "action",
        },
      ],
      edges: [
        {
          id: "e1",
          source: "when",
          target: "working",
        },
        {
          id: "e2",
          source: "working",
          target: "runs",
        },
        {
          id: "e3",
          source: "runs",
          target: "waiting",
        },
        {
          id: "e4",
          source: "waiting",
          target: "brief",
        },
      ],
    },
  },
  {
    key: "core/morning-summary",
    version: 4,
    name: "Morning summary",
    summary: "Every weekday morning your main agent posts what to focus on today.",
    pitch:
      "A short weekday note from your main agent in its own thread: what matters today and what is waiting on you.",
    whenOn:
      "Every weekday at 08:00 (your space's time zone), your main agent looks at what it knows of your priorities and the workspace and posts a short plan for the day to this routine's thread. It sends nothing outside the app.",
    agents: [],
    graph: {
      nodes: [
        {
          id: "when",
          type: "core.schedule",
          label: "Weekdays at 8",
          config: {
            at: "mon,tue,wed,thu,fri 08:00",
          },
          position: {
            x: 0,
            y: 0,
          },
          kind: "trigger",
        },
        {
          id: "ask",
          type: "core.prompt_agent",
          label: "Ask your main agent",
          config: {
            agentId: "main",
            prompt:
              "It is {{now}}. Write my morning summary in at most 8 lines: the 3 things that matter most today, anything waiting on me, and one thing you suggest I skip. Use your memory and the workspace. If you have nothing to go on, say so in one line and ask me what my priorities are this week.",
          },
          position: {
            x: 240,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "post",
          type: "core.send_message",
          label: "Post the summary",
          config: {
            text: "{{nodes.ask.output.text}}",
          },
          position: {
            x: 480,
            y: 0,
          },
          kind: "action",
        },
      ],
      edges: [
        {
          id: "e1",
          source: "when",
          target: "ask",
        },
        {
          id: "e2",
          source: "ask",
          target: "post",
        },
      ],
    },
  },
  {
    key: "core/plan-my-day",
    version: 3,
    name: "Plan my day now",
    summary: "A button that asks your main agent to plan the rest of your day.",
    pitch:
      "Run it by hand whenever you are stuck: your main agent answers with a short plan in its thread.",
    whenOn:
      "Nothing runs by itself. When you press Run now, your main agent reads what it knows of your priorities and the workspace and posts a short plan for the rest of your day to this routine's thread.",
    agents: [],
    graph: {
      nodes: [
        {
          id: "when",
          type: "core.manual",
          label: "Run now",
          config: {},
          position: {
            x: 0,
            y: 0,
          },
          kind: "trigger",
        },
        {
          id: "ask",
          type: "core.prompt_agent",
          label: "Ask your main agent",
          config: {
            agentId: "main",
            prompt:
              "It is {{now}}. I pressed the button because I want to know what to do next. Give me a plan for the rest of today in at most 6 lines, starting with the one thing to do first. Use your memory and the workspace; if you lack context, ask me one question instead.",
          },
          position: {
            x: 240,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "post",
          type: "core.send_message",
          label: "Post the plan",
          config: {
            text: "{{nodes.ask.output.text}}",
          },
          position: {
            x: 480,
            y: 0,
          },
          kind: "action",
        },
      ],
      edges: [
        {
          id: "e1",
          source: "when",
          target: "ask",
        },
        {
          id: "e2",
          source: "ask",
          target: "post",
        },
      ],
    },
  },
  {
    key: "core/weekly-memory-tidy",
    version: 3,
    name: "Weekly memory tidy-up",
    summary: "Once a week your main agent merges and trims its memory notes.",
    pitch:
      "Keeps one agent's memory short and true: duplicates merged, old notes archived, a short report to you.",
    whenOn:
      "Every Sunday at 18:00, your main agent goes through its own memory folder, merges duplicates, archives notes that are no longer true and rebuilds the index. It never deletes a note, and posts a short report to this routine's thread. Duplicate this routine and change the agent to tidy a teammate's memory.",
    agents: [],
    graph: {
      nodes: [
        {
          id: "when",
          type: "core.schedule",
          label: "Sundays at 18:00",
          config: {
            at: "sun 18:00",
          },
          position: {
            x: 0,
            y: 0,
          },
          kind: "trigger",
        },
        {
          id: "tidy",
          type: "core.prompt_agent",
          label: "Tidy memory",
          config: {
            agentId: "main",
            prompt:
              'It is {{now}}. Do your weekly memory tidy-up with the "Keep memory tidy" skill. Report in 5 lines or fewer. If your memory folder is empty, say so and stop.',
          },
          position: {
            x: 240,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "post",
          type: "core.send_message",
          label: "Post the report",
          config: {
            text: "{{nodes.tidy.output.text}}",
          },
          position: {
            x: 480,
            y: 0,
          },
          kind: "action",
        },
      ],
      edges: [
        {
          id: "e1",
          source: "when",
          target: "tidy",
        },
        {
          id: "e2",
          source: "tidy",
          target: "post",
        },
      ],
    },
  },
];

/** The bundled agents those automations ask, as installing one adds them (`bundleDeps`). */
export const bundledAgents: { key: string; name: string; summary: string; avatarSeed: string }[] = [
  {
    key: "core/lead",
    name: "Ori",
    summary: "Your main agent and thinking partner. Talk to it, and it gets the team on the job.",
    avatarSeed: "otto-lead",
  },
  {
    key: "core/quill",
    name: "Pena",
    summary: "Writes posts, emails, pitches, docs and changelogs in your voice.",
    avatarSeed: "quill-writer",
  },
];
