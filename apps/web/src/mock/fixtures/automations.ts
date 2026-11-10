import type { AutomationEdge, AutomationNode, NodeRunDto } from "@polvo/shared";

import type { AutomationRow, AutomationRunRow } from "../types";
import { fid } from "../ids";
import { AGENT, ago, AUTOMATION, K, SPACE } from "./ids";

/**
 * Automations in the graph shape of @polvo/automations (one trigger, then steps; references as
 * `{{nodes.<id>.output.<field>}}`; schedules as `mon,tue 07:00`).
 *
 * - polvera: the Research plugin's morning digest (a routine: installed and on), a hand-made weekly
 *   review that is off, and a half-finished "publish the zine" draft that still has a problem.
 * - CACI: a hand-made Slack flow, off.
 * - Muse: none, so the empty state shows.
 */

const node = (
  id: string,
  type: string,
  label: string,
  config: Record<string, unknown>,
  y: number,
  x = 0,
): AutomationNode => ({
  id,
  type,
  kind:
    type === "core.schedule" || type === "core.manual" || type === "slack.message"
      ? "trigger"
      : "action",
  label,
  config,
  position: { x, y },
});
const edge = (source: string, target: string, sourcePort?: string): AutomationEdge => ({
  id: `${source}_${sourcePort ? `${sourcePort}_` : ""}${target}`,
  source,
  target,
  ...(sourcePort ? { sourcePort } : {}),
});

/** The Research plugin's ready-made morning digest, as the plugin ships it (agent by key). */
export const researchDigestBundle = {
  pluginId: "research",
  key: "research/morning-digest",
  version: 2,
  name: "Morning research digest",
  summary: "Every weekday morning, the five stories that matter on your research topics.",
  whenOn:
    "Every weekday at 07:00, the Research plugin collects new stories from your feeds, ranks them, and Researcher writes a short digest in this automation's chat. Nothing is sent outside the app.",
  agentKey: "research/researcher",
  graph: (agentId: string) => ({
    nodes: [
      node("when", "core.schedule", "Weekdays at 07:00", { at: "mon,tue,wed,thu,fri 07:00" }, 0),
      node("collect", "research.collect", "Collect stories", {}, 140),
      node(
        "score",
        "research.score",
        "Rank what matters",
        { researchRunId: "{{nodes.collect.output.researchRunId}}" },
        280,
      ),
      node(
        "write",
        "core.prompt_agent",
        "Ask Researcher",
        {
          agentId,
          prompt:
            "It is {{now}}. Write this morning's digest from research run {{nodes.score.output.researchRunId}}: the five stories that matter most for people learning how AI works, one line each, with the source. If nothing new came in, say so in one line.",
        },
        420,
      ),
      node(
        "post",
        "core.send_message",
        "Post the digest",
        { text: "{{nodes.write.output.text}}" },
        560,
      ),
    ],
    edges: [
      edge("when", "collect"),
      edge("collect", "score"),
      edge("score", "write"),
      edge("write", "post"),
    ],
  }),
};

const digest = researchDigestBundle.graph(AGENT.polResearch);

export const automations = (): AutomationRow[] => [
  {
    id: AUTOMATION.digest,
    spaceId: SPACE.polvera,
    name: "Morning research digest",
    description: "Weekday digest of new stories on the space's research topics.",
    enabled: true,
    nodes: digest.nodes,
    edges: digest.edges,
    installedBy: "research",
    marketEntryId: "automation.morning-digest",
    lastRunAt: ago(0, 4),
    lastRunStatus: "succeeded",
    createdAt: ago(14),
    updatedAt: ago(14),
    dailyCapMicrousd: 2_000_000,
    version: 1,
  },
  {
    id: fid(K.automation, 202),
    spaceId: SPACE.polvera,
    name: "Friday lesson review",
    description:
      "Reviewer reads the week's lesson drafts; with your OK, Lesson Writer applies the notes.",
    enabled: false,
    nodes: [
      node("when", "core.schedule", "Every Friday at 15:00", { at: "fri 15:00" }, 0),
      node(
        "review",
        "core.prompt_agent",
        "Ask Reviewer",
        {
          agentId: AGENT.polReview,
          prompt:
            "Read the lesson drafts changed this week. For each one, list what is wrong or unclear, most important first. Be specific: quote the line.",
        },
        140,
      ),
      node(
        "ok",
        "core.wait_approval",
        "Wait for my OK",
        {
          summary:
            "Reviewer's notes are ready:\n\n{{nodes.review.output.text}}\n\nShall Lesson Writer apply them?",
        },
        280,
      ),
      node(
        "apply",
        "core.prompt_agent",
        "Ask Lesson Writer",
        {
          agentId: AGENT.polLesson,
          prompt:
            "Apply these review notes to the lesson drafts, one commit per lesson:\n\n{{nodes.review.output.text}}",
        },
        420,
      ),
    ],
    edges: [edge("when", "review"), edge("review", "ok"), edge("ok", "apply")],
    installedBy: null,
    marketEntryId: null,
    lastRunAt: null,
    lastRunStatus: null,
    createdAt: ago(5),
    updatedAt: ago(5),
    dailyCapMicrousd: null,
    version: 1,
  },
  {
    id: fid(K.automation, 203),
    spaceId: SPACE.polvera,
    name: "Publish the zine page",
    description: "",
    enabled: false,
    nodes: [
      node("when", "core.manual", "When I press run", {}, 0),
      node(
        "build",
        "core.prompt_agent",
        "Ask Zine Editor",
        {
          agentId: AGENT.polZine,
          prompt: "Turn this week's lesson into the zine's web page and store a new version of it.",
        },
        140,
      ),
      node(
        "publish",
        "core.call_tool",
        "Publish a page",
        // Unfinished on purpose: which page is not chosen yet, so it cannot be switched on.
        { tool: "page_publish", input: {} },
        280,
      ),
      node(
        "tell",
        "core.send_message",
        "Send me a message",
        { text: "The zine is live: {{nodes.publish.output.liveUrl}}" },
        420,
      ),
    ],
    edges: [edge("when", "build"), edge("build", "publish"), edge("publish", "tell")],
    installedBy: null,
    marketEntryId: null,
    lastRunAt: null,
    lastRunStatus: null,
    createdAt: ago(1),
    updatedAt: ago(0, 20),
    dailyCapMicrousd: null,
    version: 1,
  },
  {
    id: AUTOMATION.slackAsk,
    spaceId: SPACE.caci,
    name: "Answer shop questions from Slack",
    description: "When the team asks in Slack, the Shop Assistant answers in the thread.",
    enabled: false,
    nodes: [
      node("msg", "slack.message", "A message in #shop", { place: "#shop" }, 0),
      node(
        "ask",
        "core.prompt_agent",
        "Ask Shop Assistant",
        { agentId: AGENT.caciShop, prompt: "{{trigger.text}}" },
        140,
      ),
      node(
        "reply",
        "slack.send",
        "Reply in Slack",
        {
          place: "#shop",
          text: "{{nodes.ask.output.text}}",
          conversationKey: "{{trigger.conversationKey}}",
        },
        280,
      ),
    ],
    edges: [edge("msg", "ask"), edge("ask", "reply")],
    installedBy: null,
    marketEntryId: null,
    lastRunAt: null,
    lastRunStatus: null,
    createdAt: ago(6),
    updatedAt: ago(2),
    dailyCapMicrousd: 500_000,
    version: 3,
  },
];

const step = (
  nodeId: string,
  at: string,
  summary: string | null,
  extra: Partial<NodeRunDto> = {},
): NodeRunDto => ({
  nodeId,
  status: "succeeded",
  startedAt: at,
  finishedAt: at,
  summary,
  error: null,
  sessionId: null,
  ...extra,
});

const DIGEST_TEXT = [
  "Five things this morning:",
  "1. A study of 2,000 students finds worked examples beat AI tutors for first contact with a topic (source: journal preprint).",
  "2. Two coding-agent tools now let you cap spending per task; both default to no cap.",
  "3. A plain-language guide to context windows, with diagrams, is getting shared among teachers.",
  "4. An open benchmark for agents that use a browser was retracted after a scoring bug.",
  "5. A survey of 400 adults: most cannot say what a model's training cut-off means.",
].join("\n");

const digestRun = (n: number, days: number, failed = false): AutomationRunRow => {
  const start = ago(days, 4);
  const skipped = (nodeId: string): NodeRunDto =>
    step(nodeId, start, null, { status: "skipped", startedAt: null, finishedAt: null });
  return {
    id: fid(K.automationRun, n),
    spaceId: SPACE.polvera,
    automationId: AUTOMATION.digest,
    status: failed ? "failed" : "succeeded",
    trigger: "schedule",
    startedAt: start,
    finishedAt: start,
    nodes: [
      step("when", start, "07:00", { output: { scheduledFor: start, firedAt: start } }),
      failed
        ? step("collect", start, null, {
            status: "failed",
            error: "Two of the six feeds did not answer, twice. Nothing was collected.",
          })
        : step("collect", start, "18 stories from 6 feeds", {
            output: { researchRunId: `rr-${n}`, counts: { collect: 18 } },
          }),
      failed
        ? skipped("score")
        : step("score", start, "5 kept, 13 dropped", {
            output: { researchRunId: `rr-${n}`, counts: { score: 5 } },
          }),
      failed
        ? skipped("write")
        : // No summary on the last two: the routine's chat line shows the ranking (thread tests).
          step("write", start, null, {
            output: { text: DIGEST_TEXT, state: "succeeded", costMicrousd: 41_000 },
          }),
      failed ? skipped("post") : step("post", start, null, { output: { messageId: `msg-${n}` } }),
    ],
  };
};

export const automationRuns = (): AutomationRunRow[] => [
  digestRun(1, 0),
  digestRun(2, 1),
  digestRun(3, 2, true),
  digestRun(4, 3),
];
