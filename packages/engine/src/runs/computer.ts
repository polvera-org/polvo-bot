// Which runs are computer runs (agent's computer design, section 2). A computer run is today's
// "work without asking" run plus a shell with open internet, real git and gh, tool homes and a
// test database (`box`), and, when the owner started it, the GitHub token lent per command by the
// broker (`credential`). The check is here, in the engine, never in a prompt.
//
// It fails closed: every line must hold, and anything unknown is a standard run.
//
//   1. The instance switch is on (`POLVO_COMPUTER=on`).
//   2. The run's profile is not `untrusted`, and it is not a short ask (summary, writeup, hand-over).
//   3. The autonomy gate said yes for this run, after the space's run-env claim (G5: a computer
//      run is an autonomous run for `createRunEnvGuard`, through the one `claim`, no second path).
//   4. The computer self-test lines passed in this process (G1, G2): the launcher's `computer`
//      capability (`isolation/`, `isolationProof`).
//   5. Who started it: the space's owner in the app; a child, helper or report wake-up of a
//      computer run (it inherits its grants); a schedule routine the owner enabled and wrote, in a
//      run fired by its schedule or by the owner's Run now or Retry, decided on the editors the
//      run recorded when it copied the graph (review N1, N2); a
//      channel message only when the sender id, from the platform's verified event, is on the
//      channel plugin's owner-only sender allowlist (design 19; `senderOnAllowlist`).
//   Never in development mode (`POLVO_ISOLATION=none`); the gate refuses that too.
import { rm } from "node:fs/promises";
import path from "node:path";

import type { Automation, AutomationRun, Workspace } from "@polvo/db";
import type { RunAs, RunComputer, RunProfile } from "@polvo/kernel";
import { isWorkspaceError, parseGithubRemote } from "@polvo/workspaces";
import type { AdoptResult, CheckoutRef, Workspaces } from "@polvo/workspaces";

import { writeBrokerTokenFile } from "../computer/index.js";
import type { BrokerGrant, CredentialBroker } from "../computer/index.js";

/** Who started the run, as far as the computer decision needs to know. */
export type ComputerOrigin =
  /** A message in the app. `spaceOwner`: its author is the space's owner. */
  | { kind: "owner"; spaceOwner: boolean }
  /** A child, a helper run in its caller's folder or a report wake-up: the grants of the run it came from. */
  | { kind: "inherited"; parent: RunComputer | null }
  /** A routine. `ownerRoutine`: a schedule trigger the owner enabled, with a prompt they wrote. */
  | { kind: "routine"; ownerRoutine: boolean }
  /** A channel message. `senderTrusted`: the sender is on the plugin's allowlist (`senderOnAllowlist`). */
  | { kind: "channel"; senderTrusted: boolean };

/**
 * `source_plugin` of a routine installed from the core catalog (the Market's own entries; the API
 * calls it `MARKET_PLUGIN`). apps/api/test/routine-editors.test.ts pins the two together.
 */
export const CORE_CATALOG_SOURCE = "bundles";

/**
 * A routine the owner wrote and switched on (design 2): on, not deleted, a schedule trigger, made
 * by hand or installed from the core catalog, and whoever last saved it and whoever last switched
 * it on are both the space's owner (review M1). A member's create, edit, copy, Market update or
 * switch-on, or a save by the system (an install), gives no.
 *
 * A core catalog routine counts because the owner chose it and switched it on: its text ships
 * with this release of the app, as the agents' own instructions do, and no member or outside party
 * wrote it. A plugin's routine never counts, whoever switched it on: the GitHub review loop and
 * its kind read text from outside the space (pull requests, comments).
 */
export function isOwnerRoutine(
  row: Pick<
    Automation,
    "enabled" | "deletedAt" | "triggerType" | "sourcePlugin" | "updatedBy" | "enabledBy"
  > | null,
  ownerUserId: string,
): boolean {
  return (
    !!row &&
    row.enabled &&
    !row.deletedAt &&
    row.triggerType === "core.schedule" &&
    (row.sourcePlugin === null || row.sourcePlugin === CORE_CATALOG_SOURCE) &&
    row.updatedBy === ownerUserId &&
    row.enabledBy === ownerUserId
  );
}

/**
 * A run of a routine that gets the computer (design 2, review N1 and N2). Decided on the run, not
 * only on the row: the run executes the graph it copied when it fired, so the editors recorded
 * then must be the owner (N1: a member's snapshot stays a member's after the owner saves again),
 * and the row must still hold that same content (its hash) and be an owner routine now. And it
 * must have been fired by the routine's schedule, or by the owner's own Run now or Retry (N2: a
 * member's Run now or Retry, whose note reaches the prompt, gives no). A retry of a schedule run
 * counts as a hand start: its retrier decides.
 */
export function isOwnerRoutineRun(
  row: Pick<
    Automation,
    | "enabled"
    | "deletedAt"
    | "triggerType"
    | "sourcePlugin"
    | "updatedBy"
    | "enabledBy"
    | "contentHash"
  > | null,
  run: Pick<
    AutomationRun,
    | "automationId"
    | "triggerType"
    | "retryOf"
    | "firedBy"
    | "routineUpdatedBy"
    | "routineEnabledBy"
    | "routineHash"
  > | null,
  ownerUserId: string,
): boolean {
  if (!row || !run || !isOwnerRoutine(row, ownerUserId)) return false;
  const firedOk =
    (run.triggerType === "core.schedule" && run.retryOf === null && run.firedBy === null) ||
    run.firedBy === ownerUserId;
  return (
    firedOk &&
    run.routineUpdatedBy === ownerUserId &&
    run.routineEnabledBy === ownerUserId &&
    run.routineHash !== null &&
    run.routineHash === row.contentHash
  );
}

export interface ComputerInput {
  /** `POLVO_COMPUTER=on`. */
  computerOn: boolean;
  isolation: "users" | "none";
  profile: RunProfile;
  /** A short ask (summary, writeup, hand-over): read only, never a computer. */
  summary: boolean;
  /** The autonomy gate's answer after the run-env claim. */
  autonomyOn: boolean;
  /** The launcher's `computer` capability is ok (`capabilities().computer.ok`). */
  selfTestPassed: boolean;
  /** Null: not known (a short ask, or the switch is off and nobody looked). Never a computer. */
  origin: ComputerOrigin | null;
}

export interface ComputerDecision {
  /** Null: a standard run (or untrusted, by its profile), built exactly as before. */
  computer: RunComputer | null;
  /**
   * Why not, in a sentence, when the switch is on and the run would otherwise have been one (the
   * agent works without asking). Null when it is a computer run or nobody asked.
   */
  reason: string | null;
}

const no = (reason: string | null): ComputerDecision => ({ computer: null, reason });
const BOTH: RunComputer = { box: true, credential: true };

/** The grants the run's origin allows, or why not. Lines 5 of the table. */
function originGrants(o: ComputerOrigin): RunComputer | string {
  switch (o.kind) {
    case "owner":
      return o.spaceOwner ? BOTH : "it was not started by the space's owner";
    case "inherited":
      return o.parent?.box
        ? { box: true, credential: o.parent.credential }
        : "the run it came from is not a computer run, or its grant was lost when the engine restarted";
    case "routine":
      return o.ownerRoutine ? BOTH : "it is not a schedule routine the owner wrote and enabled";
    case "channel":
      return o.senderTrusted ? BOTH : "its sender is not on the channel's list of trusted senders";
  }
}

/**
 * Whether a channel message's sender may start a computer run (design 19): its id, as the plugin
 * read it from the platform's verified event, is on the plugin's owner-only allowlist. No id, or
 * an empty or missing list: no. Exact match only; a display name is never an id.
 */
export function senderOnAllowlist(
  senderId: string | undefined,
  trustedSenders: readonly string[] | undefined,
): boolean {
  if (typeof senderId !== "string" || !senderId) return false;
  return Array.isArray(trustedSenders) && trustedSenders.includes(senderId);
}

/** The whole decision for one run. Pure; never throws. */
export function decideComputer(i: ComputerInput): ComputerDecision {
  // Line 1: off says nothing; rollback is this one switch.
  if (!i.computerOn) return no(null);
  // Development mode never, whatever else holds.
  if (i.isolation !== "users") return no(null);
  // Line 2, before anything else.
  if (i.profile === "untrusted" || i.summary) return no(null);
  // Line 3: not working without asking. Said, so an owner who turned the computer on knows why
  // this run has none.
  if (!i.autonomyOn)
    return no(
      "Working in this chat's folder, where it can run commands. Git push, gh and tools that stay installed come with Work without asking, in the agent's settings.",
    );
  if (!i.origin) return no(null);
  const grants = originGrants(i.origin);
  if (typeof grants === "string") return no(`No computer for this run: ${grants}.`);
  // Line 4.
  if (!i.selfTestPassed)
    return no(
      "No computer for this run: the computer self-test has not passed on this server (polvo verify).",
    );
  return { computer: { ...grants }, reason: null };
}

/**
 * Computer runs by run id, so a child, a helper or a report wake-up can inherit its parent's
 * grants. In memory only: after a restart a descendant is a standard run (fails closed). Bounded:
 * the oldest entries go first.
 */
export class ComputerRuns {
  private readonly byRun = new Map<string, RunComputer>();

  constructor(private readonly max = 2000) {}

  remember(runId: string, computer: RunComputer): void {
    this.byRun.delete(runId);
    this.byRun.set(runId, { ...computer });
    while (this.byRun.size > this.max) {
      const oldest = this.byRun.keys().next().value;
      if (oldest === undefined) break;
      this.byRun.delete(oldest);
    }
  }

  forget(runId: string): void {
    this.byRun.delete(runId);
  }

  of(runId: string | null | undefined): RunComputer | null {
    if (!runId) return null;
    const c = this.byRun.get(runId);
    return c ? { ...c } : null;
  }
}

// --- the credential (design 4.2) ---------------------------------------------------------------

/** A computer run's broker token, in its run folder. */
export const BROKER_TOKEN_FILE = "broker-token";

/**
 * The repositories the broker lends for: each folder of the run with a GitHub remote, with its
 * push credential, else the space's GitHub token (`slot`). A folder with neither gets nothing.
 */
export function brokerReposOf(
  folders: readonly (Pick<Workspace, "remoteUrl" | "pushCredentialId"> & { baseBranch?: string | null } | null)[],
  slot: string | null,
): BrokerGrant["repos"][number][] {
  const out: BrokerGrant["repos"][number][] = [];
  for (const w of folders) {
    if (!w) continue;
    const gh = w.remoteUrl ? parseGithubRemote(w.remoteUrl) : null;
    const credentialId = w.pushCredentialId ?? slot;
    if (gh && credentialId) {
      out.push({
        repo: `${gh.owner}/${gh.repo}`,
        credentialId,
        ...(w.baseBranch ? { baseBranch: w.baseBranch } : {}),
      });
    }
  }
  return out;
}

/** What the run's env names, and how the lend ends. */
export interface LentBroker {
  env: { url: string; tokenFile: string };
  /**
   * Revokes the token. Safe to call more than once. The file stays until the run folder is removed
   * at the run's end (a revoked token lends nothing); removing it here could race the next
   * attempt's file.
   */
  close(): void;
}

/**
 * Issues the run's broker token and writes it to `<runDir>/broker-token`, 0600, owned by the run
 * user. Null when the broker lends this run nothing (no `credential` grant, an untrusted run).
 * The token goes to that file only: never the env, argv or a log.
 */
export async function lendBrokerToken(o: {
  broker: Pick<CredentialBroker, "issue">;
  grant: BrokerGrant;
  runDir: string;
  runAs: RunAs | null;
  /** The broker's endpoint, on the tool proxy's listener. */
  url: string;
}): Promise<LentBroker | null> {
  const issued = o.broker.issue(o.grant);
  if (!issued) return null;
  const tokenFile = path.join(o.runDir, BROKER_TOKEN_FILE);
  try {
    // A file left by the attempt before this one (the fresh-chat retry) goes first. The run folder
    // is the host's, so the run user cannot have planted anything there.
    await rm(tokenFile, { force: true });
    await writeBrokerTokenFile(tokenFile, issued.token, o.runAs);
  } catch (err) {
    issued.revoke();
    throw err;
  }
  return {
    env: { url: o.url, tokenFile },
    close: () => issued.revoke(),
  };
}

// --- the agent's commits at run end (design 8.2) ----------------------------------------------

/** What happens to the agent's commits when a run ends: a computer run's are adopted. */
export const commitsAtRunEnd = (computer: RunComputer | null | undefined): "adopt" | "fold" =>
  computer?.box ? "adopt" : "fold";

/** What the chat is told when the agent's commits could not be adopted. */
export const ADOPT_FAILED: Readonly<Record<string, string>> = {
  refused:
    "The agent's commits were not taken into this chat's branch: they no longer start from the chat's base. They are still in its folder.",
  toolarge:
    "The agent's commits were not taken into this chat's branch: they are too large to copy. They are still in its folder.",
  confinement:
    "The agent's commits were not taken into this chat's branch: its folder's git setup points outside the folder. They are still in its folder.",
};
const ADOPT_ERROR =
  "The agent's commits could not be taken into this chat's branch. They are still in its folder.";
const ADOPT_REWRITTEN =
  "The agent rewrote this chat's branch (a rebase or a reset). Its earlier commits are kept, and the branch now follows the agent's.";

/**
 * A computer run's commits into the mirror at its end, in place of the fold. Nothing is undone on
 * a refusal: the commits stay in the folder and the chat says why. Never throws; `onError` hears
 * an error that is not a refusal. Null when nothing was adopted.
 */
export async function adoptAtRunEnd(
  workspaces: Pick<Workspaces, "adoptAgentCommits">,
  ref: CheckoutRef,
  say: (message: string) => void,
  onError: (err: unknown) => void,
): Promise<AdoptResult | null> {
  try {
    const adopted = await workspaces.adoptAgentCommits(ref);
    if (adopted.rewritten) say(ADOPT_REWRITTEN);
    return adopted;
  } catch (err) {
    const refusal = isWorkspaceError(err) ? ADOPT_FAILED[err.code] : undefined;
    if (refusal) say(refusal);
    else {
      onError(err);
      say(ADOPT_ERROR);
    }
    return null;
  }
}
