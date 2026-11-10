import type { AutomationRow, AutomationRunRow } from "../types";
import { fid } from "../ids";
import { AGENT, ago, AUTOMATION, K, SPACE } from "./ids";
import { digestEdges, digestNodes } from "./market";

/**
 * Two automations: the Research plugin's morning digest (a routine: installed and on) and a
 * hand-made Slack flow.
 */
export const automations = (): AutomationRow[] => [
  {
    id: AUTOMATION.digest,
    spaceId: SPACE.polvera,
    name: "Morning research digest",
    description: "Weekday digest of new stories on the space's research topics.",
    enabled: true,
    nodes: digestNodes(),
    edges: digestEdges(),
    installedBy: "research",
    marketEntryId: "automation.morning-digest",
    lastRunAt: ago(0, 4),
    lastRunStatus: "succeeded",
    createdAt: ago(14),
    updatedAt: ago(14),
  },
  {
    id: AUTOMATION.slackAsk,
    spaceId: SPACE.caci,
    name: "Answer shop questions from Slack",
    description: "When the team asks in Slack, the Shop Assistant answers in the thread.",
    enabled: false,
    nodes: [
      {
        id: "msg",
        type: "slack.message",
        kind: "trigger",
        label: "Message in #shop",
        config: { channel: "#shop" },
        position: { x: 0, y: 80 },
      },
      {
        id: "ask",
        type: "core.agent_prompt",
        kind: "action",
        label: "Ask Shop Assistant",
        config: { agentId: AGENT.caciShop, prompt: "{{message.text}}" },
        position: { x: 260, y: 80 },
      },
      {
        id: "post",
        type: "slack.post",
        kind: "action",
        label: "Reply in thread",
        config: { thread: true },
        position: { x: 520, y: 80 },
      },
    ],
    edges: [
      { id: "e1", source: "msg", target: "ask" },
      { id: "e2", source: "ask", target: "post" },
    ],
    installedBy: null,
    marketEntryId: null,
    lastRunAt: null,
    lastRunStatus: null,
    createdAt: ago(6),
    updatedAt: ago(2),
  },
];

const digestRun = (n: number, days: number, failed = false): AutomationRunRow => {
  const start = ago(days, 4);
  return {
    id: fid(K.automationRun, n),
    spaceId: SPACE.polvera,
    automationId: AUTOMATION.digest,
    status: failed ? "failed" : "succeeded",
    trigger: "schedule",
    startedAt: start,
    finishedAt: start,
    nodes: [
      {
        nodeId: "schedule",
        status: "succeeded",
        startedAt: start,
        finishedAt: start,
        summary: "07:00",
        error: null,
        sessionId: null,
      },
      {
        nodeId: "gather",
        status: failed ? "failed" : "succeeded",
        startedAt: start,
        finishedAt: start,
        summary: failed ? null : "18 stories from 6 feeds",
        error: failed ? "Search API answered 503 twice; gave up." : null,
        sessionId: null,
      },
      {
        nodeId: "digest",
        status: failed ? "skipped" : "succeeded",
        startedAt: failed ? null : start,
        finishedAt: failed ? null : start,
        summary: failed ? null : "5 kept, 13 dropped",
        error: null,
        sessionId: null,
      },
    ],
  };
};

export const automationRuns = (): AutomationRunRow[] => [
  digestRun(1, 0),
  digestRun(2, 1),
  digestRun(3, 2, true),
  digestRun(4, 3),
];
