// Which `gh` commands the host runs. Possession of the token is refused in both switch positions.
// The production switch covers `pr merge` and a non-GET `gh api` write to a merge or a protected
// branch ref. Secrets, workflows, repository admin and Actions stay refused when the switch is off.

import { protectedNames, type PushPolicyInput } from "./push-policy.js";

const MERGE =
  "agents do not merge while production protection is on. The owner merges on GitHub, or turns protection off in Settings, Security.";
const REPO = "agents do not create or change repositories. Ask the owner.";
const SECRET = "agents do not read or set repository secrets or variables.";
const WORKFLOW = "agents do not change or start workflows. gh run view and gh run list work.";
const AUTH = "sign-in is handled for you. The token stays on the host.";
const PROJECT =
  "agents do not delete, close or unlink project boards, or delete their fields. Ask the owner. Reading items, adding them and setting their fields work.";
const GIST = "agents do not create gists.";

const TAKES_VALUE = new Set([
  "-R",
  "--repo",
  "--hostname",
  "-f",
  "-F",
  "--field",
  "--raw-field",
  "-H",
  "--header",
  "--input",
  "-q",
  "--jq",
  "-t",
  "--template",
  "--cache",
  "-p",
  "--preview",
]);

export type GhDecision = { ok: true } | { ok: false; reason: string };

/** The command words, with global flags and the values they take skipped. */
export function ghCommand(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--") {
      out.push(...args.slice(i + 1));
      break;
    }
    if (TAKES_VALUE.has(a) || a.startsWith("--repo=") || a.startsWith("--hostname=")) {
      if (TAKES_VALUE.has(a)) i += 1;
      continue;
    }
    if (a.startsWith("-")) continue;
    out.push(a);
  }
  return out;
}

function apiCall(args: readonly string[]): { method: string; endpoint: string } | null {
  const cmd = ghCommand(args);
  if (cmd[0] !== "api") return null;
  let method = "GET";
  let endpoint = "";
  let seen = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (!seen) {
      if (a === "api") seen = true;
      continue;
    }
    if (a === "-X" || a === "--method") {
      method = args[++i] ?? "GET";
      continue;
    }
    if (a.startsWith("-X") && a.length > 2) {
      method = a.slice(2);
      continue;
    }
    if (a.startsWith("--method=")) {
      method = a.slice("--method=".length);
      continue;
    }
    if (TAKES_VALUE.has(a)) {
      i += 1;
      continue;
    }
    if (a.startsWith("-")) continue;
    if (!endpoint) endpoint = a;
  }
  if (method.toUpperCase() === "GET") return null;
  return { method: method.toUpperCase(), endpoint: endpoint.split("?")[0] ?? "" };
}

function branchOfRef(endpoint: string): string | null {
  const mark = "/git/refs/heads/";
  const at = endpoint.indexOf(mark);
  if (at < 0) return null;
  return decodeURIComponent(endpoint.slice(at + mark.length).replace(/\/$/, ""));
}

export function decideGh(args: readonly string[], policy: PushPolicyInput): GhDecision {
  const no = (reason: string): GhDecision => ({ ok: false, reason });
  if (args.some((a) => a === "--show-token" || a.startsWith("--show-token="))) return no(AUTH);
  const [c0, c1] = ghCommand(args);
  if (c0 === "auth" && (c1 === "login" || c1 === "token" || c1 === "refresh")) return no(AUTH);
  if (c0 === "ssh-key" || c0 === "gpg-key") return no(AUTH);
  if (c0 === "secret" || c0 === "variable") return no(SECRET);
  if (c0 === "workflow" || (c0 === "run" && (c1 === "rerun" || c1 === "cancel")) || (c0 === "cache" && c1 === "delete"))
    return no(WORKFLOW);
  if (c0 === "repo" && (c1 === "create" || c1 === "delete" || c1 === "rename" || c1 === "archive" || c1 === "edit"))
    return no(REPO);
  if (c0 === "gist") return no(GIST);
  if (c0 === "project" && (c1 === "delete" || c1 === "close" || c1 === "unlink" || c1 === "field-delete"))
    return no(PROJECT);
  if (c0 === "pr" && c1 === "merge") return policy.protectProduction ? no(MERGE) : { ok: true };
  const api = apiCall(args);
  if (api) {
    const endpoint = api.endpoint;
    if (endpoint.endsWith("/merge") || endpoint.endsWith("/merge/"))
      return policy.protectProduction ? no(MERGE) : { ok: true };
    const branch = branchOfRef(endpoint);
    if (branch !== null) {
      if (policy.protectProduction && protectedNames(policy).has(branch.toLowerCase())) {
        return no(
          `you tried to update '${branch}'. Agents do not push to it while production protection is on. ` +
            "Push your own branch and open a pull request. The owner merges, or turns protection off in Settings, Security.",
        );
      }
      return { ok: true };
    }
    if (endpoint.includes("/actions/")) return no(WORKFLOW);
  }
  return { ok: true };
}
