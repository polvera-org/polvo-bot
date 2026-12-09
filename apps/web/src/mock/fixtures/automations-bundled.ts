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
    version: 5,
    name: "Work loop",
    summary:
      "Every hour your main agent starts the next issues on your GitHub board, when nothing else is running.",
    pitch:
      "Your main agent keeps the GitHub board moving: when the space is idle it starts the next few Ready issues as parallel work and readies a few a day.",
    whenOn:
      "Every hour from 06:00 to 22:00 (your space's time zone) it checks the work status first: nothing running, no child working, fewer than 8 children started today and fewer than 6 things waiting on you. Only then it wakes your main agent in your own chat with it. Your main agent reads your board with gh, tends stuck work, moves the next 3 to 5 Ready issues to In progress and starts one child each, readies Backlog issues, 3 a day unless your settings note says otherwise, and keeps a ledger in shared memory. Children open pull requests; you merge. It needs the GitHub plugin, your main agent with Can lead on and on its computer, a token with access to the board, and your goals: until your main agent can lead and you set goals with it, it checks quietly each hour and wakes no one. If you change the limits in its work status step, change the same numbers in the prompt: your main agent re-checks with them before it claims.",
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
          id: "status",
          type: "core.call_tool",
          label: "Read the work status",
          config: {
            tool: "work_status",
            input: {
              dailyChildCap: 8,
              awaitingOwnerCap: 6,
              fromHour: 6,
              toHour: 22,
              requireGoals: true,
              requireLead: true,
            },
          },
          position: {
            x: 240,
            y: 0,
          },
          kind: "action",
        },
        {
          id: "go",
          type: "core.branch",
          label: "Free to start work?",
          config: {
            left: "{{nodes.status.output.go}}",
            op: "eq",
            right: "true",
          },
          position: {
            x: 480,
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
              'Work loop, {{now}} (today is {{nodes.status.output.localDate}}). Follow the "Run the work loop" skill. Gate: dailyChildCap 8, awaitingOwnerCap 6, fromHour 6, toHour 22, requireGoals true, requireLead true; before you claim, call `work_status` again with these inputs, and start nothing if it says no or fails. Work status: {{nodes.status.output.why}} Stuck children: {{nodes.status.output.childrenStuck}}. Tend stuck children first. Start at most {{nodes.status.output.childrenLeftToday}} children this round, specs included. Write today\'s ledger. Answer in at most 5 lines; a round that starts nothing answers in one.',
          },
          policy: {
            retries: 0,
            onFailure: "stop",
            timeoutMs: 3600000,
          },
          position: {
            x: 720,
            y: 0,
          },
          kind: "action",
        },
      ],
      edges: [
        {
          id: "e1",
          source: "when",
          target: "status",
        },
        {
          id: "e2",
          source: "status",
          target: "go",
        },
        {
          id: "e3",
          source: "go",
          sourcePort: "true",
          target: "loop",
        },
      ],
    },
  },
  {
    key: "core/morning-brief",
    version: 3,
    name: "Morning brief",
    summary:
      "Every morning at 8 your main agent briefs you on your GitHub board in your chat with it.",
    pitch:
      "The board-driven morning note: today's priorities, what the work loop started, what waits on you and what is blocked, in your chat with your main agent.",
    whenOn:
      "Every day at 08:00 (your space's time zone) it reads the work status and wakes your main agent in your own chat with it, even when work is in flight; if you are typing to it then, it waits its turn. Your main agent reads the ledger, your board and its children and briefs you in one screen: 3 to 5 priorities for today, what started, the goals that look done, the issues readied, what waits on you, what is blocked, and one question. With no goals set yet, it opens by offering to set them with you. It starts and moves nothing. It needs the GitHub plugin and your main agent on its computer, with a token that can read the board. For a plain morning note without GitHub, use Morning summary.",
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
          id: "status",
          type: "core.call_tool",
          label: "Read the work status",
          config: {
            tool: "work_status",
            input: {},
          },
          position: {
            x: 240,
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
              "Morning brief, {{now}} (today is {{nodes.status.output.localDate}}). Follow the \"Run the work loop\" skill's brief (references/brief.md). Work status: {{nodes.status.output.why}} Working: {{nodes.status.output.childrenWorking}}, stuck: {{nodes.status.output.childrenStuck}}, waiting on me: {{nodes.status.output.awaitingOwner}}. Goals: {{nodes.status.output.goals}}. Read today's and yesterday's ledger and the board. Start nothing in this turn.",
          },
          policy: {
            retries: 0,
            onFailure: "stop",
            timeoutMs: 7200000,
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
          target: "status",
        },
        {
          id: "e2",
          source: "status",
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
