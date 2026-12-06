// The agent's git and pull request tools (pr-proposals design 2.6): `git_status`,
// `propose_pull_request`, `update_pull_request`, `withdraw_pull_request` and `list_pull_requests`.
// Host tools of the `proposals` extension, served by the MCP proxy to every harness.
//
// Nothing here pushes, merges, force-pushes, deletes, or picks a base or a branch name: a proposal
// waits in the app, and only the owner's approval there sends anything out (`service.ts` `decide`,
// behind the owner's route). The one exception is the folder's "Open pull requests without asking"
// for a run that works without asking: `propose_pull_request` then has the host approve it at once
// (`openUnasked`) and answers how the publish ended. Who may propose is the service's rule; the
// tools offer the writing ones only where it can say yes (a chat that is not a child: a lead or a
// root chat), and turn its refusals into sentences the agent can act on (`refusals.ts`).
import type { SpaceRef } from "@polvo/kernel";
import { ensureCurrentSegment, getChildByThread, getThread, getWorkspace } from "@polvo/db";
import type { Child, Thread } from "@polvo/db";
import type { KeyedMutex } from "@polvo/workspaces";
import { z } from "zod";

import type { Engine } from "../compose/index.js";
import type { HostTool, HostToolResult } from "../extension/index.js";
import { reasonsInWords } from "../orchestration/limits.js";
import { childOf } from "../orchestration/service.js";
import { effectiveBase } from "../sessions/folders-of.js";
import type { RunScope } from "../tools/scope.js";
import { refuse, refusalOf, sentences } from "./refusals.js";
import type { ProposalToolRefusal } from "./refusals.js";
import { PROPOSAL_BODY_MAX, PROPOSAL_TITLE_MAX, isWaiting } from "./service.js";
import type { ProposalActor, ProposalView, Proposals } from "./service.js";

const proposalField = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .optional()
  .describe(
    "Which proposal: its id or the first 8 characters of its id (list_pull_requests shows them). Default: this chat's live proposal.",
  );

export const gitStatusInput = z.object({});

export const proposePullRequestInput = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(PROPOSAL_TITLE_MAX)
    .describe(`One line, at most ${PROPOSAL_TITLE_MAX} characters: what the change does.`),
  body: z
    .string()
    .max(PROPOSAL_BODY_MAX)
    .describe(
      "What changed and why, and how you checked it. Plain Markdown; links and mentions are shown as text.",
    ),
  draft: z.boolean().optional().describe("Open it as a draft pull request. Default: false."),
  child: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "A lead only: propose this child's work as its own pull request instead of merging it (its id, the first 8 characters of its id, or its title). Default: your own chat's work.",
    ),
  stack: z
    .enum(["auto", "none"])
    .optional()
    .describe(
      '"auto" (default): a stacked child\'s pull request sits on yours and shows only its own changes. "none": straight into the folder\'s base branch, with your work under it included.',
    ),
});
export type ProposePullRequestInput = z.infer<typeof proposePullRequestInput>;

export const updatePullRequestInput = z.object({
  proposal: proposalField,
  title: z.string().trim().min(1).max(PROPOSAL_TITLE_MAX).optional().describe("A new title."),
  body: z.string().max(PROPOSAL_BODY_MAX).optional().describe("A new body."),
  draft: z.boolean().optional(),
  refresh: z
    .boolean()
    .optional()
    .describe(
      "Take the branch's latest work: unsaved changes are committed, and the new commit needs the owner's approval.",
    ),
});
export type UpdatePullRequestInput = z.infer<typeof updatePullRequestInput>;

export const withdrawPullRequestInput = z.object({ proposal: proposalField });
export type WithdrawPullRequestInput = z.infer<typeof withdrawPullRequestInput>;

export const listPullRequestsInput = z.object({});

/** A proposal as the agent sees it. The body is left out: the agent wrote it. */
export interface ProposalLine {
  id: string;
  title: string;
  /** Whose work: this chat's, or a child's (`child` is its id). */
  chat: string;
  child: string | null;
  state: ProposalView["state"];
  /** True while it waits on the owner (`proposed`, `failed`, `blocked`, an open one with new commits). */
  waitingOnOwner: boolean;
  /** The branch it goes into, and the proposal it is stacked on. */
  base: string;
  stackedOn: string | null;
  /** The branch name it is pushed as; chosen by Polvo. */
  branch: string | null;
  files: number;
  lines: number;
  warnings: string[];
  draft: boolean;
  /** An open pull request with commits the owner has not approved yet. */
  unpushedCommits: boolean;
  url: string | null;
  number: number | null;
  note: string | null;
  error: string | null;
}

export const lineOfProposal = (p: ProposalView): ProposalLine => ({
  id: p.id,
  title: p.title,
  chat: p.source.title,
  child: p.childId,
  state: p.state,
  waitingOnOwner: isWaiting(p),
  base: p.baseBranch,
  stackedOn: p.parentId,
  branch: p.remoteBranch,
  files: p.files,
  lines: p.lines,
  warnings: p.reasons,
  draft: p.draft,
  unpushedCommits: p.unpushed,
  url: p.prUrl,
  number: p.prNumber,
  note: p.note,
  error: p.error,
});

const WAITS =
  "Nothing is pushed until the owner approves it in the app. When it goes out, a note appears in this chat. Do not wait or poll for it: tell the owner it is ready for review, and end your turn.";

const PROPOSE_DESCRIPTION =
  "Proposes this chat's branch as a GitHub pull request, with your title and body. Unsaved work is committed first. Nothing is pushed: the owner approves it in the app, and only then is the branch pushed and the pull request opened. A lead can propose a child's work with child; a stacked child's pull request sits on the lead's. Use this whenever you are asked to open a pull request.";
/** The same tool for a run that works without asking in a folder that opens pull requests so. */
const PROPOSE_UNASKED_DESCRIPTION =
  "Opens this chat's branch as a GitHub pull request, with your title and body, without asking: this folder's settings allow it for this run. Unsaved work is committed first, then the branch is pushed and the pull request opened before the answer comes back with its link or the error. polvo never merges it. A lead can propose a child's work with child; a stacked child's pull request sits on the lead's. Use this whenever you are asked to open a pull request.";

/** After a pull request opened without asking: what the agent tells the owner. */
const OPENED_UNASKED =
  "The owner reviews it on GitHub or in the review queue; polvo never merges it. Tell the owner it is open, with the link.";

/**
 * Where a proposal the host approved (`openUnasked`) ended, in sentences the agent can act on. The
 * publish ran before this answer: open, failed, waiting on the pull request under it, or (the
 * branch moved first) back with the owner.
 */
function unaskedSentences(p: ProposalView): string[] {
  switch (p.state) {
    case "open":
      return p.prUrl
        ? [
            `Opened pull request${p.prNumber !== null ? ` #${p.prNumber}` : ""} without asking, as this folder's settings allow: ${p.prUrl}.`,
            OPENED_UNASKED,
          ]
        : [
            `Pushed ${p.remoteBranch ?? "the branch"} without asking, as this folder's settings allow, but no pull request could be opened. The owner opens it from the link in this chat.`,
          ];
    case "failed":
      return [
        `It was approved without asking, but publishing it failed${p.error ? `: ${p.error}` : ""}. Nothing is retried by itself. Tell the owner; they can retry it in the app.`,
      ];
    case "approved":
    case "publishing":
      return [
        "It was approved without asking, as this folder's settings allow; it goes out once the pull request under it is open. A note appears in this chat then.",
      ];
    default:
      return [stateSentence(p), WAITS];
  }
}

/** Where a proposal stands, in a sentence the agent can act on. */
export function stateSentence(p: ProposalView): string {
  switch (p.state) {
    case "proposed":
      return "It waits for the owner's approval in the app.";
    case "approved":
      return p.baseKind === "stack"
        ? "The owner approved it; it goes out once the pull request under it is open."
        : "The owner approved it; it goes out now.";
    case "publishing":
      return "It is being pushed and opened now.";
    case "open":
      return p.unpushed
        ? `Its pull request is open${p.prUrl ? ` (${p.prUrl})` : ""}. New commits wait for the owner's approval to go out.`
        : `Its pull request is open${p.prUrl ? `: ${p.prUrl}` : ""}.`;
    case "failed":
      return `Publishing it failed${p.error ? `: ${p.error}` : ""}. The owner can retry it in the app.`;
    case "blocked":
      return 'The pull request under it will not land. Withdraw it, then propose again with stack: "none".';
    case "merged":
      return "Its pull request was merged.";
    case "closed":
      return "Its pull request was closed without merging.";
    case "rejected":
      return `The owner rejected it${p.note ? `: ${p.note}` : ""}.`;
    case "withdrawn":
      return "It was withdrawn.";
  }
}

const size = (p: ProposalView) =>
  `${p.files} ${p.files === 1 ? "file" : "files"}, ${p.lines} ${p.lines === 1 ? "line" : "lines"} changed`;

/** The run's chat, when it is an agent's own chat at depth 0 with a copy of a repository folder. */
interface Chat {
  thread: Thread;
  /** Set when the chat is a child's: it may read, not propose. */
  child: Child | null;
}

async function chatOf(scope: RunScope): Promise<Chat | null> {
  // An untrusted run (unvetted content) never reaches these tools: it gets no tool server, and a
  // scope marked untrusted is refused here too.
  if (scope.untrusted) return null;
  if (scope.depth !== 0 || !scope.threadId || !scope.checkoutPath) return null;
  const threadId = scope.threadId;
  const thread = await getThread(scope.space, threadId);
  if (!thread || thread.kind !== "agent" || thread.agentId !== scope.agentId) return null;
  return { thread, child: await getChildByThread(scope.space, threadId) };
}

export interface ProposalToolsOptions {
  /**
   * Orchestration's per-lead-chat lock: a lead's proposal calls do not interleave with its
   * merges, syncs and spawns. Absent: the service's own lock only.
   */
  leadLocks?: KeyedMutex;
}

/** The tools' options and the service they call (`createProposalExtension` makes it). */
export interface ProposalToolsDeps extends ProposalToolsOptions {
  proposals: Proposals;
}

export function proposalTools(engine: Engine, o: ProposalToolsDeps): HostTool[] {
  const { actions, deps } = engine.internals;
  const { proposals } = o;
  const redact = (s: string) => deps.redactor.redact(s);
  const log = deps.log.child({ area: "proposals" });
  const locked = <T>(key: string, fn: () => Promise<T>): Promise<T> =>
    o.leadLocks ? o.leadLocks.run(key, fn) : fn();

  /** A service error as a refusal; anything else is thrown (the proxy answers a redacted error). */
  const refused = (err: unknown, childTitle?: string): ProposalToolRefusal => {
    const r = refusalOf(err, redact, childTitle ? { childTitle } : {});
    if (!r) throw err;
    return r;
  };

  const actor = (scope: RunScope, threadId: string): ProposalActor => {
    const lease = engine.runs.leaseOf(scope.runId);
    return {
      kind: "agent",
      runId: scope.runId,
      threadId,
      agentId: scope.agentId,
      ...(lease ? { lease } : {}),
      // The engine's own "Work without asking" gate, decided when the run started.
      ...(scope.autonomous === true ? { autonomous: true } : {}),
    };
  };

  const readable = async (scope: RunScope) => (await chatOf(scope)) !== null;
  const writable = async (scope: RunScope) => {
    const chat = await chatOf(scope);
    return chat !== null && chat.child === null;
  };

  /** What this chat may see: its own proposals, and its children's when it is a lead. */
  async function visible(space: SpaceRef, chat: Chat): Promise<ProposalView[]> {
    const all = await proposals.forThread(space, chat.thread.id);
    return chat.child ? all.filter((p) => p.source.threadId === chat.thread.id) : all;
  }

  /** The proposal `asked` names, or this chat's live one. */
  async function pick(
    space: SpaceRef,
    chat: Chat,
    asked: string | undefined,
  ): Promise<ProposalView | ProposalToolRefusal> {
    const all = await visible(space, chat);
    const ids = all.map((p) => p.id);
    if (!asked) {
      const live = await proposals.liveOf(space, chat.thread.id);
      return live ?? refuse("unknown_proposal", sentences.unknownProposal(null, ids));
    }
    const wanted = asked.trim().toLowerCase();
    const byId = all.find((p) => p.id === wanted);
    if (byId) return byId;
    const prefixed = wanted.length >= 8 ? all.filter((p) => p.id.startsWith(wanted)) : [];
    if (prefixed.length === 1) return prefixed[0]!;
    return refuse("unknown_proposal", sentences.unknownProposal(asked, ids));
  }

  const gitStatus: HostTool = {
    name: "git_status",
    description:
      "Shows your folder's git state: the branch, its base, how many kept commits it has and how far the base moved since, unsaved files, and this chat's pull request proposal with its state and link. Reads only.",
    input: gitStatusInput,
    available: readable,
    summarize: () => "Reading git status",
    async call(_raw, hctx): Promise<HostToolResult> {
      const { scope } = hctx;
      const chat = await chatOf(scope);
      if (!chat) return refuse("no_checkout", sentences.noCheckout);
      try {
        const { session, ref } = await actions.load(scope.space, scope.sessionId);
        if (!ref || !session.workspaceId) return refuse("no_checkout", sentences.noCheckout);
        const workspaceId = session.workspaceId;
        const workspace = await getWorkspace(scope.space, workspaceId);
        const st = await deps.workspaces.status(ref);
        const base = workspace ? effectiveBase(workspace, session.baseBranch) : null;
        const behind = base
          ? await deps.workspaces
              .behind({ mirrorPath: ref.mirrorPath, baseBranch: base, baseSha: ref.baseSha })
              .catch((err: unknown) => {
                log.debug(
                  { err, threadId: chat.thread.id },
                  "could not count how far a chat is behind",
                );
                return null;
              })
          : null;
        const live = await proposals.liveOf(scope.space, chat.thread.id);
        const remoteBranch =
          live?.remoteBranch ??
          (await deps.workspaces.remoteBranchOf(ref).catch((err: unknown) => {
            log.debug(
              { err, threadId: chat.thread.id },
              "could not read the recorded remote branch",
            );
            return null;
          }));
        const unsaved = st.stat.files.map((f) => f.path);
        const stacked = chat.child?.kind === "stacked";
        const parts = [
          `On ${ref.branch}${stacked ? ", cut from your lead's branch" : ""}: ${st.appCommits} kept ${st.appCommits === 1 ? "commit" : "commits"}`,
          base
            ? `${base} has ${behind === null ? "an unknown number of" : behind} new ${behind === 1 ? "commit" : "commits"} since this copy was made or synced`
            : "the folder has no base branch",
          `${unsaved.length} unsaved ${unsaved.length === 1 ? "file" : "files"}`,
        ];
        const lines = [`${parts.join("; ")}.`];
        if (!workspace?.remoteUrl)
          lines.push("This folder has no remote: its work cannot go out as a pull request.");
        if (live) lines.push(`Pull request proposal "${live.title}": ${stateSentence(live)}`);
        else if (chat.child)
          lines.push(
            "Your lead proposes pull requests for this chat: say in your report when the work is ready.",
          );
        else if (workspace?.remoteUrl)
          lines.push(
            "No pull request proposal yet. When the owner asks for one, call propose_pull_request.",
          );
        return {
          ok: true,
          output: {
            folder: workspace?.name ?? null,
            branch: ref.branch,
            base,
            ahead: st.appCommits,
            behind,
            unsaved: { files: unsaved.length, paths: unsaved.slice(0, 20) },
            skipped: st.skipped.map((s) => s.path).slice(0, 20),
            remote: !!workspace?.remoteUrl,
            remoteBranch,
            pullRequest: live ? lineOfProposal(live) : null,
            message: lines.join(" "),
          },
          summary: live ? `${ref.branch}: ${live.state}` : ref.branch,
        };
      } catch (err) {
        return refused(err);
      }
    },
  };

  const propose: HostTool = {
    name: "propose_pull_request",
    description: PROPOSE_DESCRIPTION,
    // Read after the run's "Work without asking" gate answered: says what a call really does here.
    async describe(scope) {
      const workspace = scope.workspaceId
        ? await getWorkspace(scope.space, scope.workspaceId)
        : null;
      return workspace?.openPrsUnasked === true && scope.autonomous === true
        ? PROPOSE_UNASKED_DESCRIPTION
        : PROPOSE_DESCRIPTION;
    },
    input: proposePullRequestInput,
    available: writable,
    summarize: (input) => {
      const i = input as ProposePullRequestInput;
      return `Proposing a pull request${i.child ? ` for ${i.child}` : ""}: ${i.title}`;
    },
    async call(raw, hctx): Promise<HostToolResult> {
      const input = raw as ProposePullRequestInput;
      const { scope } = hctx;
      const chat = await chatOf(scope);
      if (!chat) return refuse("no_checkout", sentences.noCheckout);
      if (chat.child) return refuse("not_allowed", sentences.childCannot);
      if (!engine.runs.leaseOf(scope.runId)) return refuse("unavailable", sentences.noLease);
      const space = scope.space;
      const made = await locked(chat.thread.id, async () => {
        let source = chat.thread.id;
        let child: Child | null = null;
        if (input.child) {
          const found = await childOf(space, chat.thread.id, input.child);
          if ("ok" in found) return found;
          child = found;
          source = found.childThreadId;
        }
        const lowerBefore = child ? await proposals.liveOf(space, chat.thread.id) : null;
        try {
          const view = await proposals.propose(space, {
            sourceThreadId: source,
            title: input.title,
            body: input.body,
            ...(input.draft !== undefined ? { draft: input.draft } : {}),
            stackOn: input.stack ?? "auto",
            ifExists: "refuse",
            by: actor(scope, chat.thread.id),
          });
          return { view, child, lowerBefore };
        } catch (err) {
          return refused(err, child?.title);
        }
      });
      if ("ok" in made) return made;
      const { child, lowerBefore } = made;
      // The folder opens pull requests without asking, and this run works without asking: the
      // host approves it now and the publish (push, pull request) runs before this answer.
      // Outside the lead's lock: it talks to the remote.
      let view = made.view;
      let unasked = false;
      if (view.state === "proposed") {
        try {
          // The lower proposal goes too only when this call made it: one made earlier still
          // waits for the owner, and this one waits on it.
          const madeLower = child && !lowerBefore && view.parentId ? [view.parentId] : [];
          const opened = await proposals.openUnasked(space, view.id, {
            by: actor(scope, chat.thread.id),
            made: madeLower,
          });
          if (opened) {
            view = opened.proposal;
            unasked = true;
          }
        } catch (err) {
          return refused(err, child?.title);
        }
      }
      const parent = view.parentId ? await proposals.get(space, view.parentId) : null;
      const where =
        view.baseKind === "stack" && parent
          ? `stacked on "${parent.title}" (it shows only this branch's changes, and goes out after that one is open)`
          : `into ${view.baseBranch}`;
      const lines = [
        `Proposed "${view.title}"${child ? ` for ${child.title}` : ""}: ${size(view)}, ${where}, as ${view.remoteBranch ?? "a polvo/ branch"}.`,
      ];
      if (parent && !lowerBefore && parent.source.threadId === chat.thread.id)
        lines.push(
          `Your own branch had no proposal, so one was made under it too: "${parent.title}" (${size(parent)}). ${unasked ? stateSentence(parent) : "The owner approves each."}`,
        );
      if (view.reasons.length > 0)
        lines.push(`The owner sees these warnings: ${reasonsInWords(view.reasons)}.`);
      if (child)
        lines.push(
          `Do not merge ${child.title} with merge_child: it goes out as its own pull request.`,
        );
      lines.push(...(unasked ? unaskedSentences(view) : [WAITS]));
      return {
        ok: true,
        output: { proposal: lineOfProposal(view), message: lines.join(" ") },
        summary: `${view.title}: ${view.state}`,
      };
    },
  };

  const update: HostTool = {
    name: "update_pull_request",
    description:
      "Changes a pull request proposal's title, body or draft flag, or takes your latest work with refresh: true. While it waits, the owner approves the new version; on an open pull request the change goes out only when the owner approves it.",
    input: updatePullRequestInput,
    available: writable,
    summarize: (input) => {
      const i = input as UpdatePullRequestInput;
      return `Updating pull request${i.proposal ? ` ${i.proposal}` : ""}`;
    },
    async call(raw, hctx): Promise<HostToolResult> {
      const input = raw as UpdatePullRequestInput;
      const { scope } = hctx;
      const chat = await chatOf(scope);
      if (!chat) return refuse("no_checkout", sentences.noCheckout);
      if (chat.child) return refuse("not_allowed", sentences.childCannot);
      if (
        input.title === undefined &&
        input.body === undefined &&
        input.draft === undefined &&
        !input.refresh
      )
        return refuse("invalid", sentences.invalid("Nothing to change."));
      const space = scope.space;
      return locked(chat.thread.id, async () => {
        const before = await pick(space, chat, input.proposal);
        if ("ok" in before) return before;
        const own = before.source.threadId === chat.thread.id;
        const childTitle = own ? undefined : before.source.title;
        let after: ProposalView;
        try {
          if (input.refresh) {
            // The branch's latest work, committed as the owner as `propose` does: under this run's
            // lease in its own copy; a child's copy only while the child is not working.
            const lease = own ? engine.runs.leaseOf(scope.runId) : null;
            if (own && !lease) return refuse("unavailable", sentences.noLease);
            const session = own ? null : await ensureCurrentSegment(space, before.source.threadId);
            const loaded = await actions.load(space, own ? scope.sessionId : session!.id);
            if (loaded.ref && loaded.ref.branch === before.branch)
              await actions.commitRef(space, loaded.rt, loaded.session, loaded.ref, {
                by: { userId: loaded.rt.owner.userId },
                ...(lease ? { lease } : {}),
              });
          }
          after = await proposals.update(space, before.id, {
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.body !== undefined ? { body: input.body } : {}),
            ...(input.draft !== undefined ? { draft: input.draft } : {}),
            ...(input.refresh ? { refresh: true as const } : {}),
            by: actor(scope, chat.thread.id),
          });
        } catch (err) {
          return refused(err, childTitle);
        }
        const moved = after.tipSha !== before.tipSha;
        const lines: string[] = [];
        if (after.state === "open")
          lines.push(
            after.unpushed
              ? `Updated: ${size(after)}. Its pull request is open; the new commits go out only when the owner approves them in the app.`
              : "Updated here. The open pull request's title and body change on GitHub with its next approved push.",
          );
        else if (after.state === "proposed")
          lines.push(
            moved
              ? `Updated to the latest commit: ${size(after)}. The owner approves this version in the app.`
              : `Updated. ${stateSentence(after)}`,
          );
        else lines.push(`Updated. ${stateSentence(after)}`);
        if (after.state === "proposed" || (after.state === "open" && after.unpushed))
          lines.push(WAITS);
        return {
          ok: true,
          output: { proposal: lineOfProposal(after), message: lines.join(" ") },
          summary: `${after.title}: ${after.state}`,
        };
      });
    },
  };

  const withdraw: HostTool = {
    name: "withdraw_pull_request",
    description:
      "Takes back a pull request proposal that still waits for the owner. Nothing was pushed. Proposals stacked on it are blocked.",
    input: withdrawPullRequestInput,
    available: writable,
    summarize: (input) => {
      const i = input as WithdrawPullRequestInput;
      return `Withdrawing pull request${i.proposal ? ` ${i.proposal}` : ""}`;
    },
    async call(raw, hctx): Promise<HostToolResult> {
      const input = raw as WithdrawPullRequestInput;
      const { scope } = hctx;
      const chat = await chatOf(scope);
      if (!chat) return refuse("no_checkout", sentences.noCheckout);
      if (chat.child) return refuse("not_allowed", sentences.childCannot);
      const space = scope.space;
      return locked(chat.thread.id, async () => {
        const found = await pick(space, chat, input.proposal);
        if ("ok" in found) return found;
        let gone: ProposalView;
        try {
          gone = await proposals.withdraw(space, found.id, { by: actor(scope, chat.thread.id) });
        } catch (err) {
          return refused(err);
        }
        const blocked = (await visible(space, chat)).filter(
          (p) => p.parentId === gone.id && p.state === "blocked",
        );
        const above =
          blocked.length > 0
            ? ` ${blocked.length === 1 ? "The proposal" : `${blocked.length} proposals`} stacked on it ${blocked.length === 1 ? "is" : "are"} now blocked: withdraw ${blocked.length === 1 ? "it" : "them"}, or propose again with stack: "none".`
            : "";
        return {
          ok: true,
          output: {
            proposal: lineOfProposal(gone),
            blocked: blocked.map((p) => p.id),
            message: `Withdrawn: "${gone.title}" will not go out. Nothing was pushed.${above}`,
          },
          summary: `${gone.title}: withdrawn`,
        };
      });
    },
  };

  const list: HostTool = {
    name: "list_pull_requests",
    description:
      "Lists this chat's pull request proposals, and its children's when you lead: their state, base, size, and link once open.",
    input: listPullRequestsInput,
    available: readable,
    summarize: () => "Listing pull requests",
    async call(_raw, hctx): Promise<HostToolResult> {
      const { scope } = hctx;
      const chat = await chatOf(scope);
      if (!chat) return refuse("no_checkout", sentences.noCheckout);
      let all: ProposalView[];
      try {
        all = await visible(scope.space, chat);
      } catch (err) {
        return refused(err);
      }
      const waiting = all.filter(isWaiting).length;
      const message =
        all.length === 0
          ? "No pull request proposals yet."
          : `${all.length} ${all.length === 1 ? "proposal" : "proposals"}, ${waiting} waiting on the owner. ${all
              .map((p) => `${p.id.slice(0, 8)} "${p.title}": ${stateSentence(p)}`)
              .join(" ")}`;
      return {
        ok: true,
        output: { proposals: all.map(lineOfProposal), message },
        summary: `${all.length} ${all.length === 1 ? "proposal" : "proposals"}`,
      };
    },
  };

  return [gitStatus, propose, update, withdraw, list];
}

// --- the agent guide --------------------------------------------------------------------------

const GUIDE = `## Pull requests

Nothing you do leaves this machine without the owner's approval. Your copy has no remote and no credentials: never run git push, never ask the owner for a token, and never say you cannot open a pull request.
- git_status shows your branch, its base, kept commits, unsaved files, and this chat's pull request proposal.
- Asked to open a pull request: call propose_pull_request with a title and a body (what changed, why, how you checked it). Your unsaved work is committed first. The owner approves it in the app; only then is the branch pushed and the pull request opened. Tell the owner it is ready for review and end your turn. Do not wait or poll.
- More work after proposing: update_pull_request with refresh: true. On an open pull request the new commits go out when the owner approves them.
- withdraw_pull_request takes back one that still waits. list_pull_requests shows each proposal's state.
- Polvo picks the branch name and the base. A refusal says what to do next: do that, never work around it.`;

/**
 * Added for a folder whose "Open pull requests without asking" is on. Whether this run works
 * without asking is decided after the guide is written, so it says both cases.
 */
const UNASKED_GUIDE = `- This folder lets pull requests open without asking when your run works without asking: then propose_pull_request pushes the branch and opens the pull request at once, and its answer has the link or the error. Otherwise the owner approves it as above. Either way polvo never merges it.`;

/** What a run that may propose is told about pull requests. */
export function proposalsGuide(o: { unasked?: boolean } = {}): string {
  if (!o.unasked) return GUIDE;
  return `${GUIDE.replace(
    "without the owner's approval.",
    "without the owner's approval, except a pull request as the last line says.",
  )}\n${UNASKED_GUIDE}`;
}

/**
 * The guide for a run that may propose (a lead or a root chat with a repository folder; a child's
 * lead proposes for it). Null for any other run.
 */
export async function proposalsGuideFor(scope: RunScope): Promise<string | null> {
  // A computer run is not offered these tools (agent's computer design 7): no guide either.
  if (scope.computer?.box) return null;
  const chat = await chatOf(scope);
  if (!chat || chat.child) return null;
  const workspace = scope.workspaceId ? await getWorkspace(scope.space, scope.workspaceId) : null;
  return proposalsGuide({ unasked: workspace?.openPrsUnasked === true });
}
