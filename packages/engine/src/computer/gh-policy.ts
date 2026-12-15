// Which `gh` commands the host runs. Possession of the token is refused in both switch positions.
// The production switch covers `pr merge` and a `gh api` write that merges (`merge`, `merge-async`,
// the merge queue) or lands on a protected branch. Secrets, workflows, repository admin and Actions stay refused when the switch is off.
//
// gh runs on the host as the API's user, so it may not touch host files: a file argument
// (`--body-file`, `-F field=@file`, `--input`) is refused unless it is `-` (the shim sends a file
// from the run as text), and commands that write files or open a shell are not on the list. No
// extension runs (`gh stack` among them): it is a program of its own. A stack of pull requests is
// `gh pr create --base` and the stacks REST API (#678).

import { decideRefUpdate, type PushPolicyInput } from "./push-policy.js";

const MERGE =
  "agents do not merge while production protection is on. The owner merges on GitHub, or turns protection off in Settings, Security.";
const REPO = "agents do not create or change repositories. Ask the owner.";
const SECRET = "agents do not read or set repository secrets or variables.";
const WORKFLOW = "agents do not change or start workflows. gh run view and gh run list work.";
const AUTH = "sign-in is handled for you. The token stays on the host.";
const PROJECT =
  "agents do not delete, close or unlink project boards, or delete their fields. Ask the owner. Reading items, adding them and setting their fields work.";
const GIST = "agents do not create gists.";
const RELEASE = "agents do not create, change or download releases. gh release view and gh release list work.";
const CHECKOUT =
  "gh runs on the host, not in your checkout, so it does not clone, check out or download. Use git in your checkout, or gh api.";
const FILE =
  "gh runs on the host, so it cannot read a file by path. Pass the text (--body), or pipe it in: --body-file - < file.";
const HOSTNAME = "gh talks to github.com only.";
const PROTECTED_WRITE =
  "that writes to a production branch, and production protection is on. Push your own branch and open a pull request. The owner merges, or turns protection off in Settings, Security.";
// `gh stack` (github/gh-stack, #678) is an extension: a program of its own that runs git in a
// checkout and force-pushes. gh runs on the host, so it is not there; GitHub's stacks REST API is.
const STACK =
  "gh stack is a gh extension: it runs git in a checkout and force-pushes, and gh runs on the host. Stack by hand: push each branch, open each pull request with gh pr create --base <the branch below>, then link them bottom to top with gh api -X POST repos/{owner}/{repo}/stacks -F 'pull_requests[]=<number>' (once per pull request, in order). gh api repos/{owner}/{repo}/stacks lists the stacks.";
const EXTENSION =
  "agents do not install or run gh extensions: one would run on the host, next to the token. Use gh api. For stacked pull requests, run gh stack to see how.";

/** Top-level commands the host runs. Anything else (codespace, extension, alias, config, …) is refused. */
const COMMANDS = new Set([
  "api",
  "auth",
  "cache",
  "issue",
  "label",
  "org",
  "pr",
  "project",
  "release",
  "repo",
  "ruleset",
  "run",
  "search",
  "status",
  "help",
  "version",
]);

/** Root and group flags that take a value, so their value is not read as a command word. */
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

/** `gh api`'s short flags that take a value. Its only boolean short flag is `-i`. */
const API_SHORT_VALUE = new Set(["X", "f", "F", "H", "q", "t", "p"]);
const API_LONG_VALUE = new Set([
  "method",
  "field",
  "raw-field",
  "header",
  "input",
  "jq",
  "template",
  "cache",
  "preview",
  "hostname",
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

interface Flag {
  name: string;
  value: string | null;
}

/**
 * pflag's grammar for the args after `api`: `--name value`, `--name=value`, `-Xvalue`, `-X=value`,
 * `-X value`, and short clusters (`-iXPUT`). Unknown long flags are read as booleans.
 */
function apiTokens(args: readonly string[]): { flags: Flag[]; positionals: string[] } {
  const flags: Flag[] = [];
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
      if (eq >= 0) flags.push({ name, value: a.slice(eq + 1) });
      else if (API_LONG_VALUE.has(name)) flags.push({ name, value: args[++i] ?? null });
      else flags.push({ name, value: null });
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j] ?? "";
        if (!API_SHORT_VALUE.has(c)) {
          flags.push({ name: c, value: null });
          continue;
        }
        let rest = a.slice(j + 1);
        if (rest.startsWith("=")) rest = rest.slice(1);
        flags.push({ name: c, value: rest !== "" ? rest : (args[++i] ?? null) });
        break;
      }
      continue;
    }
    positionals.push(a);
  }
  return { flags, positionals };
}

const LONG_OF: Record<string, string> = {
  X: "method",
  f: "raw-field",
  F: "field",
  H: "header",
  q: "jq",
  t: "template",
  p: "preview",
};

interface ApiCall {
  method: string;
  /** Without a leading `/`, the query or a trailing `/`. */
  endpoint: string;
  fields: Map<string, string>;
  /** Every field value and the stdin body: what a GraphQL document can be in. */
  text: string;
}

function apiCall(rest: readonly string[], stdin: string): ApiCall | GhDecision {
  const { flags, positionals } = apiTokens(rest);
  let method: string | null = null;
  let hasBody = false;
  let fromStdin = false;
  const fields = new Map<string, string>();
  const values: string[] = [];
  for (const f of flags) {
    const name = LONG_OF[f.name] ?? f.name;
    const v = f.value ?? "";
    if (name === "method") method = v.toUpperCase();
    else if (name === "hostname") {
      if (v.toLowerCase() !== "github.com") return { ok: false, reason: HOSTNAME };
    } else if (name === "input") {
      if (v !== "-") return { ok: false, reason: FILE };
      hasBody = true;
      fromStdin = true;
    } else if (name === "field" || name === "raw-field") {
      hasBody = true;
      const eq = v.indexOf("=");
      const key = eq < 0 ? v : v.slice(0, eq);
      const val = eq < 0 ? "" : v.slice(eq + 1);
      if (name === "field" && val.startsWith("@") && val !== "@-") return { ok: false, reason: FILE };
      fields.set(key.replace(/\[\]$/, ""), val);
      values.push(val);
    }
  }
  if (fromStdin) {
    // `--input -`: the body is the JSON on stdin, where `branch`, `base` and `ref` are then.
    try {
      const body: unknown = JSON.parse(stdin);
      if (body && typeof body === "object" && !Array.isArray(body)) {
        for (const [k, v] of Object.entries(body)) if (typeof v === "string" && !fields.has(k)) fields.set(k, v);
      }
    } catch {
      // ignore: a body that is not a JSON object names no branch, which counts as the default one
    }
  }
  let endpoint = positionals[0] ?? "";
  if (/^[a-z]+:\/\//i.test(endpoint)) {
    if (!/^https:\/\/api\.github\.com\//i.test(endpoint)) return { ok: false, reason: HOSTNAME };
    endpoint = endpoint.replace(/^https:\/\/api\.github\.com\//i, "");
  }
  endpoint = (endpoint.split("?")[0] ?? "").replace(/^\/+/, "").replace(/\/+$/, "");
  // gh sends a body, and so a POST, when fields or --input are given and -X is not.
  const m = method ?? (hasBody ? "POST" : "GET");
  return { method: m, endpoint, fields, text: [...values, stdin].join("\n") };
}

/** REST writes that are repository administration, in both switch positions. */
const ADMIN = [
  /^repos\/[^/]+\/[^/]+$/,
  /^repos\/[^/]+\/[^/]+\/(hooks|keys|collaborators|invitations|rulesets|environments|pages|transfer|topics|autolinks|forks|generate)(\/|$)/,
  /^repos\/[^/]+\/[^/]+\/branches\/.+\/protection(\/|$)/,
  /^(user|orgs\/[^/]+)\/repos$/,
];
/** GraphQL mutations that land on a branch or merge (the merge queue too), under the switch. */
const GRAPHQL_WRITE =
  /\b(mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch|createCommitOnBranch|createRef|updateRefs?|deleteRef)\b/;
/** GraphQL mutations that are administration, in both positions. */
const GRAPHQL_ADMIN =
  /\b(createRepository|deleteRepository|updateRepository|archiveRepository|cloneTemplateRepository|transferRepository|(create|update|delete)BranchProtectionRule|(create|update|delete)RepositoryRuleset)\b/;

const SECRETS = /(^|\/)(actions|dependabot|codespaces)\/(secrets|variables)(\/|$)|\/environments\/[^/]+\/(secrets|variables)(\/|$)/;
const CHILD_MERGE = "you were started for one pull request, so you do not merge. Say it is ready and stop.";

/** A write that lands on `branch` (null: GitHub picks, usually the default branch). */
function branchWrite(policy: PushPolicyInput, branch: string | null): GhDecision {
  if (branch === null) {
    if (policy.protectProduction) return { ok: false, reason: PROTECTED_WRITE };
    if (policy.child) return { ok: false, reason: "name the branch to write to." };
    return { ok: true };
  }
  const d = decideRefUpdate(policy, { oldSha: "", newSha: "f".repeat(40), ref: `refs/heads/${branch}` });
  return d.ok ? d : { ok: false, reason: d.reason };
}

function decideApi(api: ApiCall, policy: PushPolicyInput): GhDecision {
  const no = (reason: string): GhDecision => ({ ok: false, reason });
  const { method, endpoint } = api;
  if (SECRETS.test(endpoint)) return no(SECRET);
  if (method === "GET" || method === "HEAD") return { ok: true };
  if (endpoint === "graphql") {
    if (GRAPHQL_ADMIN.test(api.text)) return no(REPO);
    if (policy.child && GRAPHQL_WRITE.test(api.text))
      return no("you were started for one pull request, so gh api may not merge or write branches.");
    if (policy.protectProduction && GRAPHQL_WRITE.test(api.text)) return no(PROTECTED_WRITE);
    return { ok: true };
  }
  if (endpoint.includes("/actions/") || endpoint.endsWith("/dispatches")) return no(WORKFLOW);
  if (endpoint === "gists" || endpoint.startsWith("gists/")) return no(GIST);
  if (ADMIN.some((r) => r.test(endpoint))) return no(REPO);
  // `merge-async` is the merge gh stack asks for (a whole stack, or into the merge queue).
  if (/\/pulls\/\d+\/merge(-async)?$/.test(endpoint)) {
    if (policy.child) return no(CHILD_MERGE);
    return policy.protectProduction ? no(MERGE) : { ok: true };
  }
  if (/^repos\/[^/]+\/[^/]+\/merges$/.test(endpoint)) return branchWrite(policy, api.fields.get("base") ?? null);
  if (/^repos\/[^/]+\/[^/]+\/merge-upstream$/.test(endpoint))
    return branchWrite(policy, api.fields.get("branch") ?? null);
  if (/^repos\/[^/]+\/[^/]+\/contents(\/|$)/.test(endpoint))
    return branchWrite(policy, api.fields.get("branch") ?? null);
  const refMatch = /^repos\/[^/]+\/[^/]+\/git\/refs(?:\/(.+))?$/.exec(endpoint);
  if (refMatch) {
    let ref: string | undefined;
    try {
      ref = refMatch[1] ? `refs/${decodeURIComponent(refMatch[1])}` : api.fields.get("ref");
    } catch {
      // ignore: a ref that does not decode is refused below
      ref = undefined;
    }
    if (!ref) return no("polvo could not tell which ref that writes, so it did not run.");
    const newSha = method === "DELETE" ? "0".repeat(40) : "f".repeat(40);
    const d = decideRefUpdate(policy, { oldSha: "", newSha, ref });
    return d.ok ? d : no(d.reason);
  }
  return { ok: true };
}

/**
 * A file named by path, outside `api`: `--body-file`, `--notes-file`, `--input`, `-F` (the short
 * form of the first two), `--recover`. Only `-` (stdin) is let through. In a short cluster
 * everything after `F` is its value, so a cluster that only looks like one is refused too.
 */
function fileArgument(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--") return false;
    if (a === "--recover" || a.startsWith("--recover=")) return true;
    if (a === "--body-file" || a === "--notes-file" || a === "--input") {
      if (args[i + 1] !== "-") return true;
      i += 1;
      continue;
    }
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq > 0 && ["--body-file", "--notes-file", "--input"].includes(a.slice(0, eq))) {
      if (a.slice(eq + 1) !== "-") return true;
      continue;
    }
    if (/^-[^-]/.test(a)) {
      const at = a.indexOf("F", 1);
      if (at < 0) continue;
      let rest = a.slice(at + 1);
      if (rest.startsWith("=")) rest = rest.slice(1);
      if (rest === "") {
        if (args[i + 1] !== "-") return true;
        i += 1;
      } else if (rest !== "-") return true;
    }
  }
  return false;
}

/** Where the first command word is, with root flags and their values skipped. -1 when none. */
function commandAt(args: readonly string[]): number {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--") return i + 1 < args.length ? i + 1 : -1;
    if (TAKES_VALUE.has(a)) {
      i += 1;
      continue;
    }
    if (!a.startsWith("-")) return i;
  }
  return -1;
}

export function decideGh(args: readonly string[], policy: PushPolicyInput, stdin = ""): GhDecision {
  const no = (reason: string): GhDecision => ({ ok: false, reason });
  if (args.some((a) => a === "--show-token" || a.startsWith("--show-token="))) return no(AUTH);
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--") break;
    const host = a === "--hostname" ? args[i + 1] : a.startsWith("--hostname=") ? a.slice(11) : null;
    if (host !== null && host?.toLowerCase() !== "github.com") return no(HOSTNAME);
  }
  const [c0, c1] = ghCommand(args);
  if (c0 === undefined) return { ok: true };
  if (c0 === "auth") return c1 === "status" && !args.includes("-t") ? { ok: true } : no(AUTH);
  if (c0 === "ssh-key" || c0 === "gpg-key") return no(AUTH);
  if (c0 === "secret" || c0 === "variable") return no(SECRET);
  if (c0 === "workflow") return no(WORKFLOW);
  if (c0 === "gist") return no(GIST);
  if (c0 === "stack") return no(STACK);
  if (c0 === "extension" || c0 === "ext" || c0 === "extensions") return no(EXTENSION);
  if (!COMMANDS.has(c0)) return no(`gh ${c0} does not run through polvo.`);
  if (c0 === "api") {
    const api = apiCall(args.slice(commandAt(args) + 1), stdin);
    return "ok" in api ? api : decideApi(api, policy);
  }
  if (fileArgument(args)) return no(FILE);
  if (c0 === "run" && (c1 === "rerun" || c1 === "cancel" || c1 === "delete")) return no(WORKFLOW);
  if (c0 === "run" && c1 === "download") return no(CHECKOUT);
  if (c0 === "cache" && c1 !== "list") return no(WORKFLOW);
  if (c0 === "release" && c1 !== "view" && c1 !== "list") return no(RELEASE);
  if (c0 === "repo") {
    if (c1 === "clone" || c1 === "fork" || c1 === "sync" || c1 === "set-default") return no(CHECKOUT);
    if (c1 !== "view" && c1 !== "list" && c1 !== "gitignore" && c1 !== "license") return no(REPO);
  }
  if (c0 === "pr" && c1 === "checkout") return no(CHECKOUT);
  if (c0 === "project" && (c1 === "delete" || c1 === "close" || c1 === "unlink" || c1 === "field-delete"))
    return no(PROJECT);
  if (c0 === "pr" && c1 === "merge") {
    if (policy.child) return no(CHILD_MERGE);
    return policy.protectProduction ? no(MERGE) : { ok: true };
  }
  return { ok: true };
}

/**
 * `gh pr create` learns the head branch from git, and the host's `.git` has no commits, so the
 * branch the shim read is passed as `--head` when the command names none.
 */
export function withHead(args: readonly string[], branch: string | null): string[] {
  const [c0, c1] = ghCommand(args);
  if (!branch || c0 !== "pr" || c1 !== "create") return [...args];
  const dash = args.indexOf("--");
  const own = (dash < 0 ? args : args.slice(0, dash)).some(
    (a) => a === "-H" || a === "--head" || a.startsWith("--head=") || /^-[A-Za-z]*H/.test(a),
  );
  if (own) return [...args];
  return dash < 0 ? [...args, "--head", branch] : [...args.slice(0, dash), "--head", branch, ...args.slice(dash)];
}
