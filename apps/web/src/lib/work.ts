import type {
  EgressRefusal,
  RunEgressDto,
  SessionWorkDto,
  WorkChecksState,
} from "@polvo/shared";
import type { StatusTone } from "@polvo/ui";

/**
 * The agent's computer in the owner's words (agent-computer design 8.5, 10): a folder's work on
 * GitHub, its pull request and checks, and why the network refused a host. One place, so the
 * Work strip, the run's Network section and Settings › Security never say it two ways.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "polvo/login-timeout → main", or the branch alone without a pull request. */
export function workBranch(w: Pick<SessionWorkDto, "remoteBranch" | "pr">): string | null {
  if (!w.remoteBranch) return null;
  return w.pr ? `${w.remoteBranch} → ${w.pr.base}` : w.remoteBranch;
}

/** "On GitHub · 1 commit not pushed yet", "Nothing on GitHub yet · 2 commits not pushed yet". */
export function workPushed(w: Pick<SessionWorkDto, "remoteBranch" | "unpushed">): string {
  const where = w.remoteBranch ? "On GitHub" : "Nothing on GitHub yet";
  if (w.unpushed > 0) return `${where} · ${plural(w.unpushed, "commit")} not pushed yet`;
  return w.remoteBranch ? `${where}, up to date` : where;
}

/** The pull request's state as a status: Draft, Open, Merged or Closed. */
export function prStatus(pr: NonNullable<SessionWorkDto["pr"]>): { label: string; tone: StatusTone } {
  if (pr.state === "merged") return { label: "Merged", tone: "done" };
  if (pr.state === "closed") return { label: "Closed", tone: "quiet" };
  return pr.draft ? { label: "Draft", tone: "quiet" } : { label: "Open", tone: "working" };
}

/**
 * The checks on the branch's head. `unknown` before the first read of GitHub means not read yet;
 * after it, the token cannot read them (it lacks Commit statuses or Actions).
 */
export function checksStatus(
  state: WorkChecksState,
  seenAt: string | null,
): { label: string; tone: StatusTone } {
  switch (state) {
    case "passing":
      return { label: "Checks passing", tone: "done" };
    case "failing":
      return { label: "Checks failing", tone: "failed" };
    case "running":
      return { label: "Checks running", tone: "working" };
    case "none":
      return { label: "No checks", tone: "quiet" };
    case "unknown":
      return seenAt === null
        ? { label: "Checks not read yet", tone: "quiet" }
        : { label: "Checks not readable with this token", tone: "quiet" };
  }
}

/** "2 folders with work", for the strip's closed line. */
export function workSummary(items: readonly Pick<SessionWorkDto, "unpushed" | "pr">[]): string {
  const open = items.filter((w) => w.pr?.state === "open").length;
  const unpushed = items.filter((w) => w.unpushed > 0).length;
  const parts = [plural(items.length, "branch", "branches")];
  if (open > 0) parts.push(`${plural(open, "pull request")} open`);
  if (unpushed > 0) parts.push(`${unpushed} not pushed yet`);
  return `Work: ${parts.join(" · ")}`;
}

const REFUSALS: Record<EgressRefusal, string> = {
  auth: "The run's pass for the network was not accepted",
  method: "Not a connection the network allows",
  bad_target: "Not a valid address",
  port: "Port not allowed",
  local_name: "A name on this machine",
  not_allowlisted: "Not on the allowed list",
  dns: "The name did not resolve",
  private_address: "A private network address",
  limit: "Too many connections at once",
  connect: "Could not connect",
};

/** Why the network refused a host, in plain words. */
export const refusalWords = (reason: EgressRefusal | null): string =>
  reason ? REFUSALS[reason] : "Refused";

/** "host" for the usual HTTPS port, else "host:port". */
export const hostPort = (h: Pick<RunEgressDto, "host" | "port">): string =>
  h.port === 443 ? h.host : `${h.host}:${h.port}`;

/** "Reached 14 hosts · 2 refused": the head of a run's Network section. */
export function networkSummary(items: readonly Pick<RunEgressDto, "host" | "allowed">[]): string {
  const reached = new Set(items.filter((h) => h.allowed).map((h) => h.host)).size;
  const refused = items.filter((h) => !h.allowed).length;
  const head = `Reached ${plural(reached, "host")}`;
  return refused > 0 ? `${head} · ${refused} refused` : head;
}

/** "63 connections", "1 connection". */
export const connectsWords = (n: number): string => plural(n, "connection");
export const runsWords = (n: number): string => plural(n, "run");
