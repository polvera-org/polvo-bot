// Why a pull request tool call was refused (pr-proposals design 2.6). Every refusal has a stable
// code (tests assert on it) and one plain sentence that says what to do next, for the model and for
// the owner, who sees it on the tool's row in the transcript. The shape is orchestration's.
//
// The service refuses with `EngineError`s (`detail.reason` from `PROPOSAL_REFUSALS`, or an engine
// code); `refusalOf` turns each into the agent's sentence. Its own words are kept only where they
// carry what the agent needs (a chat's title, CI paths), and are redacted first.
import { isEngineError } from "../core/errors.js";
import type { HostToolResult } from "../extension/index.js";
import { PROPOSAL_LIVE_PER_LEAD, PROPOSAL_LIVE_PER_SPACE, PROPOSAL_REFUSALS } from "./service.js";
import type { ProposalRefusal } from "./service.js";

export const PROPOSAL_TOOL_REFUSALS = [
  ...PROPOSAL_REFUSALS,
  /** The run's chat has no copy of a repository folder (a scratch chat, a child with no folder). */
  "no_checkout",
  /** Files in the copy could not be committed (too large, a nested repository, not the agent's). */
  "unsaved_work",
  /** The copy is in use (a run, a publish), or the child is working. */
  "busy",
  /** No proposal of this chat fits the name, or the chat has none. */
  "unknown_proposal",
  /** `child`: no single child of this chat fits the name. */
  "unknown_child",
  /** A value the service cannot take (an empty title). */
  "invalid",
  /** The host cannot do it now (the run is ending, its copy is not held). */
  "unavailable",
] as const;
export type ProposalToolRefusalReason = (typeof PROPOSAL_TOOL_REFUSALS)[number];

export type ProposalToolRefusal = Extract<HostToolResult, { ok: false }> & {
  status: "refused";
  reason: ProposalToolRefusalReason;
};

export const refuse = (
  reason: ProposalToolRefusalReason,
  message: string,
): ProposalToolRefusal => ({ ok: false, status: "refused", reason, message });

export const sentences = {
  noRemote:
    "This folder has no remote to push to, so its work cannot become a pull request. Tell the owner; do not try to push it yourself.",
  nothingToPropose:
    "This branch has no changes past its base, so there is nothing to propose. Make the changes first, then call propose_pull_request.",
  mergedIntoLead: (said: string) => `${said} There is nothing to propose for it.`,
  ciPaths: (paths: string) =>
    `This branch changes CI configuration (${paths}), which is never pushed. Undo those changes in the folder, then propose again.`,
  limit: `There are already as many live pull request proposals as allowed (${PROPOSAL_LIVE_PER_LEAD} per lead chat, ${PROPOSAL_LIVE_PER_SPACE} per space). Withdraw one you no longer need with withdraw_pull_request, or wait for the owner to decide on them.`,
  exists: (id: string | null) =>
    `This chat already has a live pull request proposal${id ? ` (${id.slice(0, 8)})` : ""}. Change it with update_pull_request; pass refresh: true to take your latest work.`,
  notAllowed: (said: string) => `${said} Ask your lead, or tell the owner.`,
  childCannot:
    "A child's pull request is proposed by its lead. Say in your report that the work is ready for one.",
  notProposed: (said: string) =>
    `${said} Call list_pull_requests to see where it stands.`,
  blocked:
    'The pull request under this one will not land. Withdraw it with withdraw_pull_request, then propose again with stack: "none" to send it straight into the base branch.',
  closed: (said: string) => `${said} There is nothing to propose for it.`,
  otherFolder:
    "A pull request proposal is for the chat's main folder only. The owner sends other folders from the app.",
  noCheckout:
    "This chat has no copy of a repository folder, so there is no branch to propose or read.",
  unsavedWork:
    "Some files in the folder could not be committed (too large, a nested repository, or not yours), so the branch is not clean. Remove or shrink them, then try again.",
  busy: "The folder is in use right now (a run or a publish). Try again in a moment.",
  childBusy: (title: string) =>
    `${title} is still working, so its work cannot be committed. Wait for its report, then try again.`,
  unknownProposal: (asked: string | null, ids: string[]) =>
    `${asked ? `No pull request proposal of this chat is called "${asked}".` : "This chat has no live pull request proposal."} ${
      ids.length > 0
        ? `Its proposals: ${ids.map((i) => i.slice(0, 8)).join(", ")}.`
        : "Call propose_pull_request to make one."
    }`,
  invalid: (said: string) => `${said} Fix the input and call again.`,
  noLease: "Your copy is not held by this run right now. Try again in a moment.",
  unavailable: (said: string) => `It could not be done now: ${said}`,
};

const KNOWN: readonly string[] = PROPOSAL_REFUSALS;

/** The sentence for a service refusal with `detail.reason`. */
function forReason(
  reason: ProposalRefusal,
  said: string,
  detail: Record<string, unknown>,
): string {
  switch (reason) {
    case "no_remote":
      return sentences.noRemote;
    case "nothing_to_propose":
      return sentences.nothingToPropose;
    case "merged_into_lead":
      return sentences.mergedIntoLead(said);
    case "ci_paths": {
      const paths = Array.isArray(detail.paths) ? (detail.paths as unknown[]).map(String) : [];
      return sentences.ciPaths(paths.length > 0 ? paths.slice(0, 5).join(", ") : "CI files");
    }
    case "limit":
      return sentences.limit;
    case "exists":
      return sentences.exists(typeof detail.proposalId === "string" ? detail.proposalId : null);
    case "not_allowed":
      return sentences.notAllowed(said);
    case "not_proposed":
      return sentences.notProposed(said);
    case "blocked":
      return sentences.blocked;
    case "closed":
      return sentences.closed(said);
    case "other_folder":
      return sentences.otherFolder;
  }
}

/**
 * The refusal for an error of the proposals service, or null for one it does not know (a bug: the
 * proxy turns a throw into a redacted `error`). `redact` is applied to every word taken from it.
 */
export function refusalOf(
  err: unknown,
  redact: (text: string) => string,
  o: { childTitle?: string } = {},
): ProposalToolRefusal | null {
  if (!isEngineError(err)) return null;
  const said = redact(err.message);
  const detail = err.detail ?? {};
  const reason = typeof detail.reason === "string" ? detail.reason : null;
  if (reason && KNOWN.includes(reason))
    return refuse(reason as ProposalRefusal, forReason(reason as ProposalRefusal, said, detail));
  switch (err.code) {
    case "no_checkout":
      return refuse("no_checkout", sentences.noCheckout);
    case "unsaved_work":
      return refuse("unsaved_work", sentences.unsavedWork);
    case "busy":
    case "child_busy":
      return refuse("busy", o.childTitle ? sentences.childBusy(o.childTitle) : sentences.busy);
    case "not_found":
      return refuse("unknown_proposal", sentences.unknownProposal(null, []));
    case "not_open":
      return refuse("not_proposed", sentences.notProposed(said));
    case "closed":
      return refuse("closed", sentences.closed(said));
    case "invalid":
      return refuse("invalid", sentences.invalid(said));
    default:
      return refuse("unavailable", sentences.unavailable(said));
  }
}
