import type {
  FolderFreshness,
  ProposalDto,
  ReportFile,
  SessionDto,
  SessionWorkDto,
} from "@polvo/shared";

import { proposalWaits } from "../../lib/children";
import { safeHref } from "../../lib/links";
import { plural } from "./words";

/**
 * The chat's working state in one quiet line under the message box, and the only place it is
 * said: the branch (which is also where the folder is changed), where it goes, how far it is from
 * there, the files nobody kept yet, and its open pull request. It states, it never asks.
 */

/** One piece of the line's middle. `waiting` is drawn stronger: it is the owner's to settle. */
export interface StatusPart {
  key: "git" | "uncommitted" | "unpushed" | "pr";
  text: string;
  /** What a screen reader hears, when the text is too terse ("+12 −4"). */
  spoken?: string;
  /** The text's two counts apart from its words, so each can be drawn in its own colour. */
  diff?: { words: string; additions: number; deletions: number };
  tone: "plain" | "waiting";
}

/** The line, left to right. */
export interface StatusLineState {
  /**
   * The branch, or the words that stand in for one ("shop-site · no branch yet", "Merged into
   * Chapter 4"). `branch: false` for those words, and for a chat without a folder (`text` empty).
   */
  head: { text: string; spoken: string; branch: boolean };
  /** Where the branch goes ("dev"), when known. */
  target: string | null;
  parts: StatusPart[];
  /** This conversation's open pull request: a link to it when its address is a safe one. */
  pr: { text: string; href: string | undefined } | null;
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
  /** The conversation's folder against its base branch. Null: not read, or not a git folder. */
  freshness?: Pick<FolderFreshness, "baseBranch" | "behind" | "ahead"> | null;
  threadId: string;
  /** A child chat its lead merged: its branch and copy are gone. */
  mergedInto: { title: string } | null;
}

/**
 * "2 commits behind, 2 commits ahead of dev": only the halves that are not zero, null when level.
 * Behind counts what the base gained since this conversation's copy was made or last synced;
 * ahead counts the commits on the conversation's branch that the base does not have.
 */
export function gitSummary(behind: number, ahead: number, base: string): string | null {
  const halves = [
    behind > 0 ? `${plural(behind, "commit")} behind` : null,
    ahead > 0 ? `${plural(ahead, "commit")} ahead of` : null,
  ].filter(Boolean);
  if (halves.length === 0) return null;
  return `${halves.join(", ")} ${base}`;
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

/** A pull request on its way: said in words. Open, it is a link; ended, it is not said. */
function prWords(p: ProposalDto | null): string | null {
  switch (p?.state) {
    case "proposed":
      return "Pull request waits for your OK";
    case "approved":
    case "publishing":
      return "Pull request is being opened";
    case "failed":
      return "Pull request could not be opened";
    case "blocked":
      return "Pull request waits on another one";
    default:
      return null;
  }
}

/** This conversation's open pull request ("Pull request #53 open"), or null. */
function openPr(
  a: StatusLineInput,
  p: ProposalDto | null,
  w: SessionWorkDto | null,
): StatusLineState["pr"] {
  const named = (n: number | null, draft: boolean, url: string | null) => ({
    text: `${n ? `Pull request #${n}` : "Pull request"} ${draft ? "draft" : "open"}`,
    href: safeHref(url),
  });
  if (p) {
    // A proposal that ended (merged, closed) is the last word on this branch: nothing to link.
    if (p.state !== "open") return null;
    return named(p.prNumber ?? prNumberOf(p.prUrl), p.draft, p.prUrl);
  }
  if (w?.pr) return w.pr.state === "open" ? named(w.pr.number, w.pr.draft, w.pr.url) : null;
  if (a.session?.changes === "pr_open")
    return named(prNumberOf(a.session.prUrl), false, a.session.prUrl);
  return null;
}

/**
 * The pull requests of this chat's stack that wait on the owner, its helpers' included: they are
 * approved in the Changes sheet, so the line has to say they are there.
 */
function waitingPart(a: StatusLineInput, own: ProposalDto | null): StatusPart | null {
  const waiting = a.proposals.filter((p) => p.leadThreadId === a.threadId && proposalWaits(p));
  const others = waiting.filter((p) => p.id !== own?.id);
  const words = prWords(own);
  if (others.length === 0)
    return words ? { key: "pr", text: words, tone: own?.state === "proposed" ? "waiting" : "plain" } : null;
  const n = waiting.length;
  return {
    key: "pr",
    text: `${plural(n, "pull request")} ${n === 1 ? "waits" : "wait"} for your OK`,
    tone: "waiting",
  };
}

/**
 * The line, or null when there is nothing to say: a chat with no folder and no pull request of
 * its helpers waiting.
 */
export function statusLineOf(a: StatusLineInput): StatusLineState | null {
  const words = (text: string, parts: StatusPart[] = []): StatusLineState => ({
    head: { text, spoken: text, branch: false },
    target: null,
    parts,
    pr: null,
  });
  if (!a.workspaceName) {
    // No folder of its own, but its helpers proposed pull requests: those still wait here.
    const waiting = waitingPart(a, null);
    return waiting ? words("", [waiting]) : null;
  }
  if (a.mergedInto) return words(`Merged into ${a.mergedInto.title}`);
  const s = a.session;
  // Before the first message there is no copy of the folder yet, so no branch either.
  if (!s || !s.workspaceId || !s.branch) {
    const waiting = waitingPart(a, null);
    return words(`${a.workspaceName} · no branch yet`, waiting ? [waiting] : []);
  }

  const proposal = proposalOf(a);
  const work = a.work.find((w) => w.sessionId === s.id && w.workspaceId === s.workspaceId) ?? null;
  const branch = proposal?.remoteBranch ?? work?.remoteBranch ?? s.branch;
  const target = work?.pr?.base || proposal?.baseBranch || a.baseBranch;
  const parts: StatusPart[] = [];

  // Counted against the folder's base branch, which is named: it is the target unless an open
  // pull request goes somewhere else.
  const f = a.freshness;
  const git = f ? gitSummary(f.behind ?? 0, f.ahead ?? 0, f.baseBranch) : null;
  if (git) parts.push({ key: "git", text: git, tone: "plain" });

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
        ...(lines
          ? { diff: { words: files, additions: r.additions, deletions: r.deletions } }
          : {}),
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

  // Only once the branch is on GitHub: before that, "ahead" already counts the same commits.
  if (work && work.remoteBranch !== null && work.unpushed > 0)
    parts.push({
      key: "unpushed",
      text: `${plural(work.unpushed, "commit")} not pushed yet`,
      tone: "plain",
    });
  else if (proposal?.state === "open" && proposal.unpushed)
    parts.push({ key: "unpushed", text: "New commits not sent yet", tone: "plain" });

  const waiting = waitingPart(a, proposal);
  if (waiting) parts.push(waiting);
  return {
    head: { text: branch, spoken: `Branch ${branch}`, branch: true },
    target: target ?? null,
    parts,
    pr: openPr(a, proposal, work),
  };
}

/** The branch, where it goes and its state in words, for the name of the button that opens the changes. */
export function statusLineWords(line: StatusLineState): string {
  const head = line.target ? `${line.head.spoken}, going into ${line.target}` : line.head.spoken;
  return [head, ...line.parts.map((p) => p.spoken ?? p.text)].filter(Boolean).join(". ");
}
