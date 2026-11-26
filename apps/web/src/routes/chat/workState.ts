import type { ProposalDto, ReportFile, SessionDto, SessionWorkDto } from "@polvo/shared";

import { plural } from "./words";

/**
 * The chat's working state in one quiet line under the message box: the branch and where it goes,
 * the files nobody kept yet, kept work that has not been sent, and the pull request. It replaces
 * the cards that used to ask about changes after every turn: it states, it never asks.
 */

/** One piece of the line. `waiting` is the only one drawn stronger: files nobody kept yet. */
export interface StatusPart {
  key: "branch" | "merged" | "uncommitted" | "kept" | "unpushed" | "pr";
  text: string;
  /** What a screen reader hears, when the text is too terse ("+12 −4"). */
  spoken?: string;
  tone: "plain" | "waiting";
}

export interface StatusLineInput {
  /** The current conversation's session. Null before the first message. */
  session: Pick<SessionDto, "id" | "workspaceId" | "branch" | "changes" | "prUrl" | "folders"> | null;
  /** The folder's name, as the owner called it. Null: the chat has no folder. */
  workspaceName: string | null;
  /** The folder's base branch, when known. */
  baseBranch: string | null;
  /**
   * What the working folder held at the end of the newest finished turn of this conversation
   * (`FinalReport`). Null: not read (no finished turn on screen). It only moves when a turn ends,
   * so the count does not flicker while a run is going.
   */
  report: { files: readonly ReportFile[]; additions: number; deletions: number } | null;
  /** The chat's pull request proposals (the lead's stack, for a child). */
  proposals: readonly ProposalDto[];
  /** The chat's Work rows, as GitHub has them. */
  work: readonly SessionWorkDto[];
  threadId: string;
  /** A child chat its lead merged: its branch and copy are gone. */
  mergedInto: { title: string } | null;
}

const ENDED_WITH_PR = new Set<ProposalDto["state"]>(["open", "merged", "closed"]);
const LIVE = new Set<ProposalDto["state"]>([
  "proposed",
  "approved",
  "publishing",
  "open",
  "blocked",
  "failed",
]);

/** The proposal the line is about: this chat's own, for this branch; a live one first. */
function proposalOf(a: StatusLineInput): ProposalDto | null {
  if (!a.session) return null;
  const own = a.proposals.filter(
    (p) =>
      p.source.threadId === a.threadId &&
      p.workspaceId === a.session!.workspaceId &&
      p.branch === a.session!.branch,
  );
  return own.find((p) => LIVE.has(p.state)) ?? own.find((p) => ENDED_WITH_PR.has(p.state)) ?? null;
}

/** "#12" from a pull request's address. */
function prNumberOf(url: string | null): number | null {
  const m = /\/pull\/(\d+)(?:[/?#]|$)/.exec(url ?? "");
  return m ? Number(m[1]) : null;
}

function prPart(a: StatusLineInput, p: ProposalDto | null, w: SessionWorkDto | null): StatusPart | null {
  const part = (text: string): StatusPart => ({ key: "pr", text, tone: "plain" });
  if (p) {
    const n = p.prNumber ?? prNumberOf(p.prUrl);
    const named = n ? `Pull request #${n}` : "Pull request";
    switch (p.state) {
      case "proposed":
        return part("Pull request waits for your OK");
      case "approved":
      case "publishing":
        return part("Pull request is being opened");
      case "failed":
        return part("Pull request could not be opened");
      case "blocked":
        return part("Pull request waits on another one");
      case "open":
        return part(`${named} ${p.draft ? "draft" : "open"}`);
      case "merged":
        return part(`${named} merged`);
      case "closed":
        return part(`${named} closed`);
      default:
        return null;
    }
  }
  if (w?.pr) {
    const state = w.pr.state === "open" ? (w.pr.draft ? "draft" : "open") : w.pr.state;
    return part(`Pull request #${w.pr.number} ${state}`);
  }
  if (a.session?.changes === "pr_open") {
    const n = prNumberOf(a.session.prUrl);
    return part(n ? `Pull request #${n} open` : "Pull request open");
  }
  return null;
}

/**
 * The parts of the line, in order, or null when the chat has no folder (nothing to say). Clean,
 * it is the branch alone.
 */
export function statusLineOf(a: StatusLineInput): StatusPart[] | null {
  if (!a.workspaceName) return null;
  if (a.mergedInto)
    return [{ key: "merged", text: `Merged into ${a.mergedInto.title}`, tone: "plain" }];
  const s = a.session;
  // Before the first message there is no copy of the folder yet, so no branch either.
  if (!s || !s.workspaceId || !s.branch)
    return [{ key: "branch", text: `${a.workspaceName} · no branch yet`, tone: "plain" }];

  const proposal = proposalOf(a);
  const work = a.work.find((w) => w.sessionId === s.id && w.workspaceId === s.workspaceId) ?? null;
  const branch = proposal?.remoteBranch ?? work?.remoteBranch ?? s.branch;
  const base = work?.pr?.base || proposal?.baseBranch || a.baseBranch;
  const parts: StatusPart[] = [
    {
      key: "branch",
      text: base ? `${branch} → ${base}` : branch,
      spoken: base ? `Branch ${branch}, going into ${base}` : `Branch ${branch}`,
      tone: "plain",
    },
  ];

  if (s.changes === "uncommitted") {
    const r = a.report;
    if (r && r.files.length > 0) {
      const files = plural(r.files.length, "uncommitted file");
      const lines = r.additions + r.deletions > 0;
      parts.push({
        key: "uncommitted",
        text: lines ? `${files} +${r.additions} −${r.deletions}` : files,
        spoken: lines
          ? `${files}: ${plural(r.additions, "line")} added, ${r.deletions} removed`
          : files,
        tone: "waiting",
      });
    } else parts.push({ key: "uncommitted", text: "Uncommitted files", tone: "waiting" });
  } else {
    // The default folder is clean: say so for another folder of the chat that is not.
    const other = (s.folders ?? []).filter((f) => f.changes === "uncommitted");
    if (other.length > 0)
      parts.push({
        key: "uncommitted",
        text: `Uncommitted files in ${other.map((f) => f.name).join(", ")}`,
        tone: "waiting",
      });
  }

  if (s.changes === "committed" && (!proposal || !LIVE.has(proposal.state)) && !work?.pr)
    parts.push({ key: "kept", text: "Kept changes not sent anywhere yet", tone: "plain" });

  if (work && work.unpushed > 0)
    parts.push({
      key: "unpushed",
      text: `${plural(work.unpushed, "commit")} not pushed yet`,
      tone: "plain",
    });
  else if (proposal?.state === "open" && proposal.unpushed)
    parts.push({ key: "unpushed", text: "New commits not sent yet", tone: "plain" });

  const pr = prPart(a, proposal, work);
  if (pr) parts.push(pr);
  return parts;
}

/** The whole line in words, for the button's name. */
export const statusLineWords = (parts: readonly StatusPart[]): string =>
  parts.map((p) => p.spoken ?? p.text).join(". ");
