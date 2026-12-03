import type { AutomationEdge, AutomationNode } from "@polvo/shared";

/**
 * The four ready-made automations of @polvo/bundles (`content/automations/*.json`), as the
 * plugin ships them: agents written by key (`core/lead`). Copied from the package; the mock
 * installs them the way `install` does (switched off, with their source).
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
    key: "core/morning-summary",
    version: 3,
    name: "Morning summary",
    summary: "Every weekday morning your main agent posts what to focus on today.",
    pitch:
      "A short weekday note from your main agent in its own thread: what matters today and what is waiting on you.",
    whenOn:
      "Every weekday at 08:00 (your space's time zone), your main agent looks at what it knows of your priorities and the workspace and posts a short plan for the day to this routine's thread. It sends nothing outside the app.",
    agents: ["core/lead"],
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
            agentId: "core/lead",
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
    version: 2,
    name: "Plan my day now",
    summary: "A button that asks your main agent to plan the rest of your day.",
    pitch:
      "Run it by hand whenever you are stuck: your main agent answers with a short plan in its thread.",
    whenOn:
      "Nothing runs by itself. When you press Run now, your main agent reads what it knows of your priorities and the workspace and posts a short plan for the rest of your day to this routine's thread.",
    agents: ["core/lead"],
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
            agentId: "core/lead",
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
    version: 2,
    name: "Weekly memory tidy-up",
    summary: "Once a week your main agent merges and trims its memory notes.",
    pitch:
      "Keeps one agent's memory short and true: duplicates merged, old notes archived, a short report to you.",
    whenOn:
      "Every Sunday at 18:00, your main agent goes through its own memory folder, merges duplicates, archives notes that are no longer true and rebuilds the index. It never deletes a note, and posts a short report to this routine's thread. Duplicate this routine and change the agent to tidy a teammate's memory.",
    agents: ["core/lead"],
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
            agentId: "core/lead",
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
