import type { RunEvent } from "@polvo/shared";

import { fid } from "../ids";
import { buildScript, materialize, type ScriptKind } from "../scripts";
import type { DiffRow, EventRow, MessageRow, RunRow, SessionRow } from "../types";
import { AGENT, ago, K, SPACE, WORKSPACE } from "./ids";

interface PastPrompt {
  text: string;
  kind: ScriptKind;
  /** Minutes before now the prompt was sent. */
  minutesAgo: number;
  decision?: "approve" | "deny";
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
}

function past(s: PastSession, out: ChatSeed): void {
  let counter = 0;
  const id = () => fid(K.misc, s.n * 1000 + ++counter);
  const created = ago(0, 0, s.prompts[0]?.minutesAgo ?? 0);
  let last = created;
  let changes = s.changes ?? "none";
  s.prompts.forEach((p, i) => {
    const runId = fid(K.run, s.n * 10 + i);
    const at = ago(0, 0, p.minutesAgo);
    const done = ago(0, 0, Math.max(0, p.minutesAgo - 1));
    last = done;
    const script = buildScript({
      kind: p.kind,
      prompt: p.text,
      seed: runId,
      id,
      agentName: s.agentName,
      workspaceName: s.workspaceName ?? null,
      delegate: s.delegate ?? null,
    });
    const events: RunEvent[] = materialize(runId, script.steps, p.decision);
    const usage = [...events].reverse().find((e) => e.type === "usage");
    out.messages.push({
      id: fid(K.message, s.n * 10 + i),
      spaceId: s.spaceId,
      sessionId: sid(s.n),
      runId,
      text: p.text,
      createdAt: at,
    });
    out.runs.push({
      id: runId,
      spaceId: s.spaceId,
      sessionId: sid(s.n),
      agentId: s.agentId,
      status: "succeeded",
      error: null,
      lastSeq: events.length,
      costUsd: usage?.type === "usage" ? (usage.costUsd ?? null) : null,
      startedAt: at,
      finishedAt: done,
      createdAt: at,
    });
    for (const e of events)
      out.events.push({ id: `${runId}:${e.seq}`, spaceId: s.spaceId, event: e });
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
    status: "idle",
    changes,
    prUrl: null,
    parentSessionId: s.parentSessionId ?? null,
    createdAt: created,
    updatedAt: last,
  });
}

/** Past sessions with finished transcripts: plain answers, one approval, one delegation, one diff. */
export function chat(): ChatSeed {
  const out: ChatSeed = { sessions: [], messages: [], runs: [], events: [], diffs: [] };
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
      prompts: [
        { text: "How should I list the new stoneware mugs?", kind: "default", minutesAgo: 60 * 26 },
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
      prompts: [{ text: "Ideas for the spring newsletter", kind: "default", minutesAgo: 60 * 3 }],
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
          minutesAgo: 60 * 5 - 1,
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
      delegate: { agentId: AGENT.polResearch, name: "Researcher", childSessionId: sid(202) },
      prompts: [
        {
          text: "Research how tokenizers split words, for the next lesson",
          kind: "delegation",
          minutesAgo: 60 * 5,
        },
      ],
    },
    out,
  );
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
      prompts: [
        { text: "Outline the lesson on context windows", kind: "default", minutesAgo: 60 * 30 },
        { text: "Shorter, please. Three beats max.", kind: "default", minutesAgo: 60 * 29 },
      ],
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
      prompts: [{ text: "Deploy the preview build", kind: "approval", minutesAgo: 60 * 50 }],
    },
    out,
  );
  return out;
}
