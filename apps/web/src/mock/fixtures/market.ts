import type { AgentInput, AutomationEdge, AutomationNode, MarketEntryDto } from "@polvo/shared";

import type { MarketInstallRow } from "../types";
import { AGENT, AUTOMATION, SKILL, SPACE } from "./ids";

/** What installing an entry creates in the space. */
export type MarketTemplate =
  | { kind: "agent"; agent: Partial<AgentInput> & { name: string; slug: string } }
  | { kind: "skill"; skill: { name: string; description: string; body: string } }
  | {
      kind: "automation";
      automation: {
        name: string;
        description: string;
        nodes: AutomationNode[];
        edges: AutomationEdge[];
      };
    };

export type MarketCatalogEntry = Omit<MarketEntryDto, "installed" | "installedId"> & {
  template: MarketTemplate;
};

export const digestNodes = (): AutomationNode[] => [
  {
    id: "schedule",
    type: "core.schedule",
    kind: "trigger",
    label: "Weekdays at 7:00",
    config: { cron: "0 7 * * 1-5" },
    position: { x: 0, y: 80 },
  },
  {
    id: "gather",
    type: "research.gather",
    kind: "action",
    label: "Gather sources",
    config: { topics: ["AI education", "agentic engineering"], maxStories: 20 },
    position: { x: 260, y: 80 },
  },
  {
    id: "digest",
    type: "research.digest",
    kind: "action",
    label: "Write digest",
    config: { keep: 5 },
    position: { x: 520, y: 80 },
  },
];
export const digestEdges = (): AutomationEdge[] => [
  { id: "e1", source: "schedule", target: "gather" },
  { id: "e2", source: "gather", target: "digest" },
];

/** Bundled catalog (host-level). `installed` is computed per space from `marketInstalls`. */
export const marketCatalog: MarketCatalogEntry[] = [
  {
    id: "agent.researcher",
    kind: "agent",
    name: "Researcher",
    summary: "Finds and checks sources.",
    description:
      "An agent that searches, reads and rates sources, with the fact-check habit built in.",
    version: "1.0.0",
    pluginId: "research",
    tags: ["research", "writing"],
    template: {
      kind: "agent",
      agent: {
        name: "Researcher",
        slug: "researcher",
        job: "Finds and checks sources",
        instructions: "Find primary sources. Say how confident you are and why.",
      },
    },
  },
  {
    id: "skill.research-digest",
    kind: "skill",
    name: "research-digest",
    summary: "Summarise articles into a morning digest.",
    description: "Groups stories by topic and keeps the five that matter, one line each.",
    version: "1.0.0",
    pluginId: "research",
    tags: ["research"],
    template: {
      kind: "skill",
      skill: {
        name: "research-digest",
        description: "Summarise a set of articles into a short morning digest.",
        body: "# Research digest\n\nGroup stories by topic. Keep at most five. One line each, with the source.\n",
      },
    },
  },
  {
    id: "automation.morning-digest",
    kind: "automation",
    name: "Morning research digest",
    summary: "Every weekday at 7:00, a digest of what changed.",
    description: "Gathers stories on your topics overnight and writes a five-item digest.",
    version: "1.0.0",
    pluginId: "research",
    tags: ["research", "routine"],
    template: {
      kind: "automation",
      automation: {
        name: "Morning research digest",
        description: "Weekday digest of new stories on the space's research topics.",
        nodes: digestNodes(),
        edges: digestEdges(),
      },
    },
  },
  {
    id: "agent.support-triage",
    kind: "agent",
    name: "Support Triage",
    summary: "Sorts incoming questions and drafts replies.",
    description: "Reads new messages, tags them and drafts a reply for you to send.",
    version: "1.0.0",
    pluginId: "slack",
    tags: ["support"],
    template: {
      kind: "agent",
      agent: {
        name: "Support Triage",
        slug: "support-triage",
        job: "Sorts incoming questions and drafts replies",
        instructions: "Tag each message (question, bug, praise). Draft a reply; never send it.",
      },
    },
  },
  {
    id: "agent.code-reviewer",
    kind: "agent",
    name: "Code Reviewer",
    summary: "Reviews diffs before you commit.",
    description: "Looks for bugs first, missing tests second, style last.",
    version: "1.0.0",
    pluginId: null,
    tags: ["code"],
    template: {
      kind: "agent",
      agent: {
        name: "Code Reviewer",
        slug: "code-reviewer",
        job: "Reviews diffs before they are committed",
        instructions: "Look for bugs first, style last.",
      },
    },
  },
  {
    id: "skill.release-notes",
    kind: "skill",
    name: "release-notes",
    summary: "Turn merged changes into release notes.",
    description: "Groups changes by New, Improved and Fixed, written for users.",
    version: "1.0.0",
    pluginId: null,
    tags: ["code", "writing"],
    template: {
      kind: "skill",
      skill: {
        name: "release-notes",
        description: "Turn merged changes into user-facing release notes.",
        body: "# Release notes\n\nGroup by New, Improved, Fixed. Lead with what the user can now do.\n",
      },
    },
  },
  {
    id: "automation.weekly-summary",
    kind: "automation",
    name: "Weekly summary",
    summary: "Friday recap of what your agents did.",
    description: "Every Friday afternoon, an agent summarises the week's sessions.",
    version: "1.0.0",
    pluginId: null,
    tags: ["routine"],
    template: {
      kind: "automation",
      automation: {
        name: "Weekly summary",
        description: "Friday recap of the week's sessions.",
        nodes: [
          {
            id: "schedule",
            type: "core.schedule",
            kind: "trigger",
            label: "Fridays at 16:00",
            config: { cron: "0 16 * * 5" },
            position: { x: 0, y: 80 },
          },
          {
            id: "ask",
            type: "core.agent_prompt",
            kind: "action",
            label: "Summarise the week",
            config: { prompt: "Summarise this week's sessions in five bullets." },
            position: { x: 260, y: 80 },
          },
        ],
        edges: [{ id: "e1", source: "schedule", target: "ask" }],
      },
    },
  },
];

/** What each fixture space already has from the market. */
export const marketInstalls = (): MarketInstallRow[] => [
  {
    id: `${SPACE.polvera}:agent.researcher`,
    spaceId: SPACE.polvera,
    entryId: "agent.researcher",
    installedId: AGENT.polResearch,
  },
  {
    id: `${SPACE.polvera}:skill.research-digest`,
    spaceId: SPACE.polvera,
    entryId: "skill.research-digest",
    installedId: SKILL.polDigest,
  },
  {
    id: `${SPACE.polvera}:automation.morning-digest`,
    spaceId: SPACE.polvera,
    entryId: "automation.morning-digest",
    installedId: AUTOMATION.digest,
  },
];
