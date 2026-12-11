import type { ChangeProposalDetail } from "@polvo/shared";
import type { Scoped } from "../types";
import { fid } from "../ids";
import { AGENT, AUTOMATION, SPACE } from "./ids";

const step = (id: string, type: string, label: string, config: Record<string, string>, y: number) => ({
  id,
  type,
  kind: type === "core.schedule" ? ("trigger" as const) : ("action" as const),
  label,
  config,
  position: { x: 0, y },
});
const DIGEST_BEFORE = {
  nodes: [
    step("when", "core.schedule", "Every morning", { at: "daily 08:00" }, 0),
    step("ask", "core.send_message", "Post the digest", { text: "Here is the digest.\nIt covers yesterday." }, 100),
  ],
  edges: [{ id: "e1", source: "when", target: "ask" }],
};
const DIGEST_AFTER = {
  nodes: [
    step("when", "core.schedule", "Every morning", { at: "mon,wed 09:00" }, 0),
    step("ask", "core.send_message", "Post the digest", { text: "Here is the digest.\nIt covers the last two days.\nOpen items come first." }, 100),
    step("check", "core.wait_approval", "Ask me first", { summary: "Send the digest?" }, 200),
  ],
  edges: [
    { id: "e1", source: "when", target: "ask" },
    { id: "e2", source: "ask", target: "check" },
  ],
};

const REVIEWER_BEFORE = "Look for bugs first, style last.";
const REVIEWER_AFTER = [
  "Look for bugs first, style last.",
  "",
  "With each review:",
  "- Say which tests you ran and what they showed.",
  "- Name the file and line for every finding.",
  "- Keep the whole review under 300 words.",
].join("\n");

export function changeProposals(): Scoped<ChangeProposalDetail>[] {
  const time = new Date().toISOString();
  return [
    {
      spaceId: SPACE.mavu,
      id: fid(14, 523),
      title: "Ask for a test result with each review",
      reason: "Ask for a test result with each review.",
      kind: "agent_prompt",
      state: "open",
      proposerAgentId: AGENT.mavuReviewer,
      targetId: AGENT.mavuReviewer,
      proposerRunId: null,
      sourceThreadId: null,
      supersedesId: null,
      baseHash: "reviewer-1",
      beforeSnapshot: { instructions: REVIEWER_BEFORE },
      currentHash: "reviewer-1",
      current: { instructions: REVIEWER_BEFORE },
      drifted: false,
      targetMissing: false,
      redacted: false,
      payload: { instructions: REVIEWER_AFTER },
      agentName: "Code Reviewer",
      summaryLines: ["Change to the system prompt of Code Reviewer", "1 line now, 6 lines after"],
      createdAt: time,
      updatedAt: time,
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      appliedVersion: null,
    },
    {
      spaceId: SPACE.mavu,
      id: fid(14, 178),
      title: "Run the digest twice a week, with a check",
      reason: "Daily digests were mostly unread. Twice a week with an approval keeps it useful.",
      kind: "automation",
      state: "open",
      proposerAgentId: AGENT.mavuReviewer,
      targetId: AUTOMATION.digest,
      proposerRunId: null,
      sourceThreadId: null,
      supersedesId: null,
      baseHash: "digest-1",
      beforeSnapshot: {
        name: "Morning digest",
        description: "",
        enabled: true,
        dailyCapMicrousd: null,
        graph: DIGEST_BEFORE,
      },
      currentHash: "digest-1",
      current: {
        name: "Morning digest",
        description: "",
        enabled: true,
        dailyCapMicrousd: null,
        graph: DIGEST_BEFORE,
      },
      drifted: false,
      targetMissing: false,
      redacted: false,
      payload: {
        action: "update",
        name: "Morning digest",
        description: "",
        enabled: true,
        dailyCapMicrousd: 5_000_000,
        graph: DIGEST_AFTER,
      },
      summaryLines: [
        'Change to "Morning digest"',
        "Schedule: Every day at 08:00 → Mon, Wed at 09:00",
        "Runs on a schedule as you, with your computer access",
        "Daily limit: space default → $5.00",
        'Step added: "Ask me first"',
        'Step edited: "Every morning"',
        'Step edited: "Post the digest"',
      ],
      graphDiff: { added: ["check"], removed: [], changed: ["ask", "when"], edgesChanged: true },
      issues: [],
      createdAt: time,
      updatedAt: time,
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      appliedVersion: null,
    },
  ];
}
