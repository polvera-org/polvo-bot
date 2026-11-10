import type { RunEvent, RunEventBody } from "@polvo/shared";

import { fid } from "../ids";
import type { Step } from "../player";
import { buildLongScript, buildScript, materialize, type ScriptKind } from "../scripts";
import type { DiffRow, EventRow, MessageRow, PlaybackRow, RunRow, SessionRow } from "../types";
import { AGENT, ago, K, SPACE, threadOf, WORKSPACE } from "./ids";

interface PastPrompt {
  text: string;
  kind: ScriptKind;
  /** Minutes before now the prompt was sent. */
  minutesAgo: number;
  decision?: "approve" | "deny";
  /**
   * Leave the run unfinished: `working` is a long run already under way, `approval` is paused on
   * its approval card. Only on the last prompt of a session.
   */
  live?: "working" | "approval";
}

interface PastSession {
  n: number;
  spaceId: string;
  agentId: string;
  agentName: string;
  title: string;
  workspaceId: string | null;
  workspaceName?: string;
  harness: string;
  model: string;
  pickedBy?: SessionRow["pickedBy"];
  changes?: SessionRow["changes"];
  parentSessionId?: string | null;
  /** Position in the agent's thread. Omitted for delegated work (no thread). */
  segment?: number;
  delegate?: { agentId: string; name: string; childSessionId: string | null };
  prompts: PastPrompt[];
}

const sid = (n: number) => fid(K.session, n);

export interface ChatSeed {
  sessions: SessionRow[];
  messages: MessageRow[];
  runs: RunRow[];
  events: EventRow[];
  diffs: DiffRow[];
  playback: PlaybackRow[];
}

/** Events of the steps before the approval card, the card itself, and what is left to play. */
function pauseOnApproval(runId: string, steps: Step[]) {
  const at = steps.findIndex((s) => s.branch && s.body.type === "approval.requested");
  const card = steps[at];
  if (!card?.branch || card.body.type !== "approval.requested") return null;
  const events = materialize(runId, steps.slice(0, at));
  const push = (body: RunEventBody) => events.push({ runId, seq: events.length + 1, ...body });
  push(card.body);
  push({ type: "run.status", status: "awaiting_approval" });
  return {
    events,
    rest: steps.slice(at + 1),
    awaiting: { approvalId: card.body.approvalId, branch: card.branch },
  };
}

function past(s: PastSession, out: ChatSeed): void {
  let counter = 0;
  const id = () => fid(K.misc, s.n * 1000 + ++counter);
  const created = ago(0, 0, s.prompts[0]?.minutesAgo ?? 0);
  let last = created;
  let changes = s.changes ?? "none";
  let status: SessionRow["status"] = "idle";
  s.prompts.forEach((p, i) => {
    const runId = fid(K.run, s.n * 10 + i);
    const at = ago(0, 0, p.minutesAgo);
    const done = ago(0, 0, Math.max(0, p.minutesAgo - 1));
    last = done;
    out.messages.push({
      id: fid(K.message, s.n * 10 + i),
      spaceId: s.spaceId,
      sessionId: sid(s.n),
      runId,
      text: p.text,
      createdAt: at,
    });

    let events: RunEvent[];
    let runStatus: RunRow["status"] = "succeeded";
    if (p.live === "working") {
      const long = buildLongScript({ prompt: p.text, seed: runId, id });
      events = materialize(runId, long.steps.slice(0, long.played));
      out.playback.push({
        id: runId,
        spaceId: s.spaceId,
        steps: long.steps.slice(long.played),
        awaiting: null,
      });
      runStatus = "running";
      status = "running";
      last = ago(0);
    } else {
      const script = buildScript({
        kind: p.kind,
        prompt: p.text,
        seed: runId,
        id,
        agentName: s.agentName,
        workspaceName: s.workspaceName ?? null,
        delegate: s.delegate ?? null,
      });
      const paused = p.live === "approval" ? pauseOnApproval(runId, script.steps) : null;
      if (paused) {
        events = paused.events;
        out.playback.push({
          id: runId,
          spaceId: s.spaceId,
          steps: paused.rest,
          awaiting: paused.awaiting,
        });
        runStatus = "awaiting_approval";
        status = "awaiting_approval";
        last = at;
      } else {
        events = materialize(runId, script.steps, p.decision);
      }
      if (script.diffFiles) {
        out.diffs.push({
          id: sid(s.n),
          spaceId: s.spaceId,
          sessionId: sid(s.n),
          branch: `agent/${s.title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .slice(0, 30)}`,
          base: "main",
          files: script.diffFiles,
          additions: script.diffFiles.reduce((n, f) => n + f.additions, 0),
          deletions: script.diffFiles.reduce((n, f) => n + f.deletions, 0),
        });
        if (!s.changes) changes = "uncommitted";
      }
    }
    const finished = runStatus === "succeeded";
    const usage = [...events].reverse().find((e) => e.type === "usage");
    out.runs.push({
      id: runId,
      spaceId: s.spaceId,
      sessionId: sid(s.n),
      agentId: s.agentId,
      status: runStatus,
      error: null,
      lastSeq: events.length,
      costUsd: usage?.type === "usage" ? (usage.costUsd ?? null) : null,
      startedAt: at,
      finishedAt: finished ? done : null,
      createdAt: at,
    });
    for (const e of events)
      out.events.push({ id: `${runId}:${e.seq}`, spaceId: s.spaceId, event: e });
  });
  out.sessions.push({
    id: sid(s.n),
    spaceId: s.spaceId,
    title: s.title,
    agentId: s.agentId,
    workspaceId: s.workspaceId,
    harness: s.harness,
    model: s.model,
    pickedBy: s.pickedBy ?? "router",
    branch: s.workspaceId
      ? `agent/${s.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .slice(0, 30)}`
      : null,
    status,
    changes,
    prUrl: null,
    parentSessionId: s.parentSessionId ?? null,
    threadId: s.segment === undefined ? null : threadOf(s.agentId),
    segmentIndex: s.segment ?? 0,
    createdAt: created,
    updatedAt: last,
  });
}

const H = 60;

/**
 * Sessions behind the fixture threads. Each one is a segment of its agent's thread (`segment`),
 * except delegated work, which has no thread and hangs off its parent session.
 *
 * polvera, the space the app opens on, shows every state: the Lesson Writer waits on an approval
 * card, the Researcher is in the middle of a long run, the Zine Editor has an unread answer.
 */
export function chat(): ChatSeed {
  const out: ChatSeed = {
    sessions: [],
    messages: [],
    runs: [],
    events: [],
    diffs: [],
    playback: [],
  };

  /* ---- CACI ---- */
  past(
    {
      n: 101,
      spaceId: SPACE.caci,
      agentId: AGENT.caciShop,
      agentName: "Shop Assistant",
      title: "Listings for the new mugs",
      workspaceId: null,
      harness: "claude",
      model: "sonnet",
      segment: 0,
      prompts: [
        { text: "How should I list the new stoneware mugs?", kind: "default", minutesAgo: 26 * H },
      ],
    },
    out,
  );
  past(
    {
      n: 102,
      spaceId: SPACE.caci,
      agentId: AGENT.caciCopy,
      agentName: "Copywriter",
      title: "Spring newsletter ideas",
      workspaceId: null,
      harness: "claude",
      model: "sonnet",
      pickedBy: "owner",
      segment: 0,
      prompts: [{ text: "Ideas for the spring newsletter", kind: "default", minutesAgo: 3 * H }],
    },
    out,
  );

  /* ---- polvera ---- */
  // Lesson Writer: an older conversation, then a new one that now waits for the owner's OK.
  past(
    {
      n: 203,
      spaceId: SPACE.polvera,
      agentId: AGENT.polLesson,
      agentName: "Lesson Writer",
      title: "Context window lesson outline",
      workspaceId: WORKSPACE.polBook,
      workspaceName: "book",
      harness: "claude",
      model: "opus",
      pickedBy: "owner",
      segment: 0,
      prompts: [
        { text: "Outline the lesson on context windows", kind: "default", minutesAgo: 30 * H },
        { text: "Shorter, please. Three beats max.", kind: "default", minutesAgo: 29 * H },
      ],
    },
    out,
  );
  past(
    {
      n: 202,
      spaceId: SPACE.polvera,
      agentId: AGENT.polResearch,
      agentName: "Researcher",
      title: "Sources on tokenizers",
      workspaceId: null,
      harness: "claude",
      model: "sonnet",
      pickedBy: "agent",
      parentSessionId: sid(201),
      prompts: [
        {
          text: "Find two or three solid sources on: how tokenizers split words",
          kind: "default",
          minutesAgo: 5 * H - 1,
        },
      ],
    },
    out,
  );
  past(
    {
      n: 201,
      spaceId: SPACE.polvera,
      agentId: AGENT.polLesson,
      agentName: "Lesson Writer",
      title: "Tokenizer lesson research",
      workspaceId: WORKSPACE.polBook,
      workspaceName: "book",
      harness: "claude",
      model: "opus",
      pickedBy: "owner",
      segment: 1,
      delegate: { agentId: AGENT.polResearch, name: "Researcher", childSessionId: sid(202) },
      prompts: [
        {
          text: "Research how tokenizers split words, for the next lesson",
          kind: "delegation",
          minutesAgo: 5 * H,
        },
        {
          text: "Good. Now deploy the draft to the preview page",
          kind: "approval",
          minutesAgo: 12,
          live: "approval",
        },
      ],
    },
    out,
  );
  // Researcher: yesterday's answers, then a long run that is still going.
  past(
    {
      n: 204,
      spaceId: SPACE.polvera,
      agentId: AGENT.polResearch,
      agentName: "Researcher",
      title: "Agent tooling this week",
      workspaceId: null,
      harness: "claude",
      model: "sonnet",
      segment: 0,
      prompts: [
        { text: "Which sources do you trust most on evals?", kind: "default", minutesAgo: 27 * H },
        { text: "And which ones should I stop reading?", kind: "default", minutesAgo: 26 * H },
        {
          text: "Collect what changed in agent tooling this week",
          kind: "default",
          minutesAgo: 3,
          live: "working",
        },
      ],
    },
    out,
  );
  // Zine Editor: answered a few hours ago; the owner has not read it yet.
  past(
    {
      n: 205,
      spaceId: SPACE.polvera,
      agentId: AGENT.polZine,
      agentName: "Zine Editor",
      title: "Zine issue on tokenizers",
      workspaceId: WORKSPACE.polBook,
      workspaceName: "book",
      harness: "claude",
      model: "sonnet",
      pickedBy: "owner",
      changes: "committed",
      segment: 0,
      prompts: [
        {
          text: "Plan an eight page zine from the tokenizer lesson",
          kind: "default",
          minutesAgo: 50 * H,
        },
        {
          text: "Tighten page three, it says the same thing twice",
          kind: "default",
          minutesAgo: 2 * H,
        },
      ],
    },
    out,
  );

  /* ---- Muse ---- */
  past(
    {
      n: 302,
      spaceId: SPACE.muse,
      agentId: AGENT.museBuilder,
      agentName: "Builder",
      title: "Deploy the preview build",
      workspaceId: WORKSPACE.museApp,
      workspaceName: "muse-app",
      harness: "cursor",
      model: "auto",
      pickedBy: "owner",
      segment: 0,
      prompts: [{ text: "Deploy the preview build", kind: "approval", minutesAgo: 50 * H }],
    },
    out,
  );
  past(
    {
      n: 301,
      spaceId: SPACE.muse,
      agentId: AGENT.museBuilder,
      agentName: "Builder",
      title: "Fix date formatting on history",
      workspaceId: WORKSPACE.museApp,
      workspaceName: "muse-app",
      harness: "cursor",
      model: "auto",
      pickedBy: "owner",
      segment: 1,
      prompts: [
        {
          text: "Fix the date formatting bug on the history screen",
          kind: "diff",
          minutesAgo: 45,
        },
      ],
    },
    out,
  );
  return out;
}
