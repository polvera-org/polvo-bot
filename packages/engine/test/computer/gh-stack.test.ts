// Stacked pull requests through the host's gh (#678). `gh stack` is a gh extension (github/gh-stack):
// a program that runs git in a checkout and force-pushes, so neither it nor `gh extension` runs on
// the host. A stack is made with `gh pr create --base <branch below>` and GitHub's stacks REST API
// (`repos/{owner}/{repo}/stacks`), which only groups pull requests. Merging a stack stays the
// owner's under production protection, whichever endpoint asks for it (`merge-async`, the merge
// queue).
import { describe, expect, it } from "vitest";

import { decideGh } from "../../src/computer/gh-policy.js";
import type { PushPolicyInput } from "../../src/computer/push-policy.js";

const policy = (on: boolean, extra: Partial<PushPolicyInput> = {}): PushPolicyInput => ({
  protectProduction: on,
  protectedBranches: [],
  baseBranches: [],
  child: null,
  ...extra,
});
const child = { prNumber: 4, prBranch: "polvo/fix", ownBranches: [], refused: null };
/** Every policy a run can have: switch on and off, with and without a pull-request child grant. */
const ALL = [policy(true), policy(false), policy(true, { child }), policy(false, { child })];

const reason = (args: string[], p: PushPolicyInput, stdin = ""): string => {
  const d = decideGh(args, p, stdin);
  return d.ok ? "" : d.reason;
};

// Every subcommand of gh-stack v0.3.0 (cmd/*.go), and the bare command.
const STACK_SUBCOMMANDS = [
  [],
  ["--help"],
  ["init"],
  ["add", "feat-b"],
  ["checkout", "12"],
  ["rebase"],
  ["rebase", "--continue"],
  ["modify"],
  ["sync"],
  ["push"],
  ["submit", "--draft"],
  ["link", "101", "102"],
  ["merge", "3"],
  ["view", "--json"],
  ["unstack", "3"],
  ["delete", "3"],
  ["up"],
  ["down"],
  ["top"],
  ["bottom"],
  ["trunk"],
  ["switch"],
  ["feedback"],
  ["alias"],
  ["version"],
];

const EXTENSION_SUBCOMMANDS = [
  [],
  ["list"],
  ["install", "github/gh-stack"],
  ["upgrade", "stack"],
  ["remove", "stack"],
  ["exec", "stack", "view"],
  ["browse"],
  ["search", "stack"],
  ["create", "x"],
];

/** `[name, args]` rows, so a test name reads the subcommand. */
const named = (rows: string[][]): [string, string[]][] => rows.map((r) => [r.join(" ") || "(alone)", r]);

describe("gh stack and gh extension", () => {
  it.each(named(STACK_SUBCOMMANDS))("gh stack %s is refused with the way to stack instead", (_name, sub) => {
    for (const p of ALL) {
      const r = reason(["stack", ...sub], p);
      expect(r).toMatch(/gh stack is a gh extension/);
      // What to do instead: the base of the pull request, and the stacks API.
      expect(r).toContain("gh pr create --base");
      expect(r).toContain("repos/{owner}/{repo}/stacks");
    }
  });

  it("gh stack is refused behind root flags too", () => {
    expect(reason(["-R", "o/r", "stack", "view"], policy(false))).toMatch(/gh stack is a gh extension/);
    expect(reason(["--repo=o/r", "stack", "submit"], policy(false))).toMatch(/gh stack is a gh extension/);
  });

  it.each(named(EXTENSION_SUBCOMMANDS))("gh extension %s is refused: it would run a program on the host", (_name, sub) => {
    for (const p of ALL) {
      const r = reason(["extension", ...sub], p);
      expect(r).toMatch(/agents do not install or run gh extensions/);
      expect(r).toContain("gh stack");
    }
    // `ext` is gh's alias of `extension`.
    expect(reason(["ext", ...sub], policy(false))).toMatch(/agents do not install or run gh extensions/);
  });
});

describe("the stacks REST API", () => {
  const create = ["api", "-X", "POST", "repos/{owner}/{repo}/stacks", "-F", "pull_requests[]=101", "-F", "pull_requests[]=102"];

  it("reads, links, adds and unstacks in every position: it groups pull requests and writes no branch", () => {
    for (const p of ALL) {
      expect(decideGh(["api", "repos/o/r/stacks"], p).ok).toBe(true);
      expect(decideGh(["api", "repos/o/r/stacks?pull_request=102"], p).ok).toBe(true);
      expect(decideGh(["api", "repos/{owner}/{repo}/stacks/42"], p).ok).toBe(true);
      expect(decideGh(["api", "repos/o/r/pulls/102", "--jq", ".stack"], p).ok).toBe(true);
      expect(decideGh(create, p).ok).toBe(true);
      expect(decideGh(["api", "--method", "POST", "repos/o/r/stacks", "--input", "-"], p, '{"pull_requests":[101,102]}').ok).toBe(true);
      expect(decideGh(["api", "-X", "POST", "repos/o/r/stacks/42/add", "-F", "pull_requests[]=104"], p).ok).toBe(true);
      expect(decideGh(["api", "-X", "POST", "repos/o/r/stacks/42/unstack"], p).ok).toBe(true);
    }
  });

  it("a body naming a file is still refused", () => {
    expect(reason(["api", "-X", "POST", "repos/o/r/stacks", "--input", "body.json"], policy(false))).toMatch(/cannot read a file/);
  });
});

describe("merging a stack stays the owner's under protection", () => {
  const asyncMerge = ["api", "-X", "PUT", "repos/o/r/pulls/103/merge-async", "-f", "merge_method=squash"];

  it("pulls/N/merge-async is a merge, like pulls/N/merge", () => {
    expect(reason(asyncMerge, policy(true))).toMatch(/agents do not merge while production protection is on/);
    expect(reason(["api", "--method=PUT", "https://api.github.com/repos/o/r/pulls/103/merge-async/"], policy(true))).toMatch(
      /agents do not merge/,
    );
    // A body alone makes gh send a POST: still a merge.
    expect(reason(["api", "repos/o/r/pulls/103/merge-async", "-f", "merge_action=merge_queue"], policy(true))).toMatch(
      /agents do not merge/,
    );
    expect(reason(asyncMerge, policy(false, { child }))).toMatch(/you were started for one pull request/);
    expect(decideGh(asyncMerge, policy(false)).ok).toBe(true);
  });

  it("polling a merge-async request is a read", () => {
    for (const p of ALL) expect(decideGh(["api", "repos/o/r/pulls/103/merge-async/0f1e-uuid"], p).ok).toBe(true);
  });

  it("adding a pull request to the merge queue (GraphQL enqueuePullRequest) is a merge", () => {
    const q = "query=mutation { enqueuePullRequest(input: {pullRequestId: \"PR_1\"}) { mergeQueueEntry { id } } }";
    expect(reason(["api", "graphql", "-f", q], policy(true))).toMatch(/production branch/);
    expect(reason(["api", "graphql", "-f", q], policy(false, { child }))).toMatch(/may not merge or write branches/);
    expect(decideGh(["api", "graphql", "-f", q], policy(false)).ok).toBe(true);
  });
});
