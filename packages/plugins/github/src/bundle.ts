// Bundled content (contract §4): the three automations the repo switches install per repository,
// as instances (G10): review only, "Fix small things" and "Review and fix issues". They run the
// roster's own agents, not agents of this plugin: Vero (`core/wren`) reviews and Ayan
// (`core/bram`) fixes and syncs, so a PR review and a chat review share Vero's rubric, and the
// owner's model and caps on each apply. Installing an automation installs them from the core
// catalog when missing (`bundleDeps`). Every GitHub run is under the untrusted profile, which the
// engine enforces whatever the agent: no tools, no skills, no memory, no shell; the host commits
// the edits and runs the checks. None installs on enable. Config values that are exactly
// `{ "$param": name }` are filled from `githubAutomationParams` at install; a copy stored before a
// parameter existed is rendered with that parameter's default (`paramDefaults`), so it still
// updates and resets.
import type { AutomationGraph, Bundle, BundledAutomation, GraphNode } from "@polvo/kernel";
import {
  GITHUB_BUNDLE_KEYS as KEYS,
  GITHUB_NODE_TYPES as T,
  githubAutomationParamDefaults,
  type GithubAutomationParams,
} from "@polvo/shared";

export { KEYS };

const P = (name: keyof GithubAutomationParams) => ({ $param: name });
const at = (i: number) => ({ x: i * 240, y: 0 });

function reviewNodes(): GraphNode[] {
  return [
    { id: "when", type: T.pullRequest, label: "A pull request changes", config: { repo: P("repo"), onlyLabel: P("onlyLabel") }, position: at(0) },
    {
      id: "review",
      type: T.review,
      label: "Review it",
      config: {
        repo: "{{trigger.repo}}",
        prNumber: "{{trigger.prNumber}}",
        headSha: "{{trigger.headSha}}",
        agentId: KEYS.reviewer,
        harness: P("harness"),
        reviewsPerDay: P("reviewsPerDay"),
        answerers: P("answerers"),
      },
      position: at(1),
    },
    {
      id: "has_human",
      type: "core.branch",
      label: "Anything for me?",
      config: { left: "{{nodes.review.output.needsHuman}}", op: "gt", right: "0" },
      position: at(2),
    },
    {
      id: "escalate",
      type: T.escalate,
      label: "Ask me",
      config: { reviewId: "{{nodes.review.output.reviewId}}" },
      position: at(3),
    },
    {
      id: "fix_ok",
      type: T.fix,
      label: "Fix what I approved",
      config: {
        reviewId: "{{nodes.review.output.reviewId}}",
        findings: "approved",
        agentId: KEYS.fixer,
        harness: P("harness"),
        fixesPerDay: P("fixesPerDay"),
        checks: P("checks"),
      },
      position: at(4),
    },
  ];
}

const reviewEdges = [
  { id: "e1", source: "when", target: "review" },
  { id: "e2", source: "review", sourcePort: "reviewed", target: "has_human" },
  { id: "e3", source: "has_human", sourcePort: "true", target: "escalate" },
  { id: "e4", source: "escalate", sourcePort: "approved", target: "fix_ok" },
];

export const reviewPrsGraph: AutomationGraph = { nodes: reviewNodes(), edges: reviewEdges };

export const reviewFixPrsGraph: AutomationGraph = {
  nodes: [
    ...reviewNodes(),
    {
      id: "has_minor",
      type: "core.branch",
      label: "Small things to fix?",
      config: { left: "{{nodes.review.output.minor}}", op: "gt", right: "0" },
      position: { x: 480, y: 160 },
    },
    {
      id: "fix_minor",
      type: T.fix,
      label: "Fix the small things",
      config: {
        reviewId: "{{nodes.review.output.reviewId}}",
        findings: "minor",
        agentId: KEYS.fixer,
        harness: P("harness"),
        fixesPerDay: P("fixesPerDay"),
        checks: P("checks"),
      },
      position: { x: 720, y: 160 },
    },
  ],
  edges: [
    ...reviewEdges,
    { id: "e5", source: "review", sourcePort: "reviewed", target: "has_minor" },
    { id: "e6", source: "has_minor", sourcePort: "true", target: "fix_minor" },
  ],
};

/** "Review and fix issues" (design §2.3): the fixer's tries when a check the fix broke stays red. */
const RESOLVE_ATTEMPTS = 4;

/**
 * A later try with only type and lint errors left runs on this model (github-loop design §2.5,
 * owner decision): strong enough for type errors, cheaper than the fixer's own.
 */
export const RESOLVE_RETRY_MODEL = "claude-sonnet-5-5";

/** The fix steps of "Review and fix issues": the fixer (Ayan), its tries, landing, checks required. */
const resolveFix = (o: { reviewId: string; findings: "all" | "answered" | "ci" }) => ({
  reviewId: o.reviewId,
  findings: o.findings,
  agentId: KEYS.fixer,
  harness: P("harness"),
  fixesPerDay: P("fixesPerDay"),
  checks: P("checks"),
  attempts: RESOLVE_ATTEMPTS,
  retryModel: RESOLVE_RETRY_MODEL,
  landFixes: P("landFixes"),
  checksMode: P("checksMode"),
  noChecks: "refuse",
});

/**
 * "Review and fix issues" (design §2.3, §2.4, §2.6). A head change gets the autonomous review,
 * which asks its questions as threads itself; every finding that is not a question is fixed. An
 * `answered` firing skips the review and fixes the answered questions on the PR's current head.
 * github-loop design §4.1–4.3: `ci_failed` fixes what GitHub CI found on the head (`ci` scope,
 * a fix round like any other); `base_sync`, fired instead of the review for a head behind or in
 * conflict with its base, brings it up to date (`github.sync`), and the merged head is reviewed.
 * `ci_resumed` (version 5): the head's fix waited for GitHub CI, which GitHub had not started, and
 * CI has run since; the review's findings are fixed then, with no second review of the head.
 * Version 6 (#116, and version 3 of the other two): the review step gets "Who may answer", whose
 * comments its prompt then reads as well.
 * Version 7 (#235, and version 4 of the other two): the trigger acts only on pull requests that
 * carry the repository's label, when one is set.
 */
export const reviewResolvePrsGraph: AutomationGraph = {
  nodes: [
    {
      id: "when",
      type: T.pullRequest,
      label: "A pull request changes, or I answer",
      config: {
        repo: P("repo"),
        events: ["opened", "new_commit", "ready_for_review", "answered", "ci_failed", "base_sync", "ci_resumed"],
        answerers: P("answerers"),
        onlyLabel: P("onlyLabel"),
      },
      position: at(0),
    },
    {
      id: "is_answer",
      type: "core.branch",
      label: "Did I answer a question?",
      config: { left: "{{trigger.event}}", op: "eq", right: "answered" },
      position: at(1),
    },
    {
      id: "review",
      type: T.review,
      label: "Review it",
      config: {
        repo: "{{trigger.repo}}",
        prNumber: "{{trigger.prNumber}}",
        headSha: "{{trigger.headSha}}",
        agentId: KEYS.reviewer,
        harness: P("harness"),
        reviewsPerDay: P("reviewsPerDay"),
        rubric: "autonomous",
        answerers: P("answerers"),
      },
      position: at(2),
    },
    {
      id: "has_fixable",
      type: "core.branch",
      label: "Anything to fix?",
      config: { left: "{{nodes.review.output.fixable}}", op: "gt", right: "0" },
      position: at(3),
    },
    {
      id: "fix_all",
      type: T.fix,
      label: "Fix what the review found",
      config: resolveFix({ reviewId: "{{nodes.review.output.reviewId}}", findings: "all" }),
      position: at(4),
    },
    {
      id: "is_ci",
      type: "core.branch",
      label: "Started by a CI failure?",
      config: { left: "{{trigger.event}}", op: "eq", right: "ci_failed" },
      position: { x: 240, y: 320 },
    },
    {
      id: "fix_ci",
      type: T.fix,
      label: "Fix what CI found",
      config: {
        ...resolveFix({ reviewId: "{{trigger.reviewId}}", findings: "ci" }),
        headSha: "{{trigger.headSha}}",
      },
      position: { x: 480, y: 320 },
    },
    {
      id: "is_resumed",
      type: "core.branch",
      label: "Did CI run after the fix waited for it?",
      config: { left: "{{trigger.event}}", op: "eq", right: "ci_resumed" },
      position: { x: 240, y: 640 },
    },
    {
      id: "fix_resumed",
      type: T.fix,
      label: "Fix what the review found, now CI runs",
      config: {
        ...resolveFix({ reviewId: "{{trigger.reviewId}}", findings: "all" }),
        headSha: "{{trigger.headSha}}",
      },
      position: { x: 480, y: 640 },
    },
    {
      id: "is_base",
      type: "core.branch",
      label: "Behind its base, or in conflict?",
      config: { left: "{{trigger.event}}", op: "eq", right: "base_sync" },
      position: { x: 240, y: 480 },
    },
    {
      id: "sync",
      type: T.sync,
      label: "Merge the base in",
      config: {
        repo: "{{trigger.repo}}",
        prNumber: "{{trigger.prNumber}}",
        headSha: "{{trigger.headSha}}",
        baseSha: "{{trigger.baseSha}}",
        agentId: KEYS.fixer,
        harness: P("harness"),
        landFixes: P("landFixes"),
        checksMode: P("checksMode"),
        fixesPerDay: P("fixesPerDay"),
        checks: P("checks"),
        attempts: RESOLVE_ATTEMPTS,
      },
      position: { x: 480, y: 480 },
    },
    {
      id: "fix_answers",
      type: T.fix,
      label: "Fix what I answered",
      config: {
        ...resolveFix({ reviewId: "{{trigger.reviewId}}", findings: "answered" }),
        headSha: "{{trigger.headSha}}",
        questionIds: "{{trigger.questionIds}}",
      },
      position: { x: 480, y: 160 },
    },
  ],
  edges: [
    { id: "e1", source: "when", target: "is_answer" },
    { id: "e2", source: "is_answer", sourcePort: "false", target: "is_ci" },
    { id: "e6", source: "is_ci", sourcePort: "true", target: "fix_ci" },
    { id: "e7", source: "is_ci", sourcePort: "false", target: "is_resumed" },
    { id: "e10", source: "is_resumed", sourcePort: "true", target: "fix_resumed" },
    { id: "e11", source: "is_resumed", sourcePort: "false", target: "is_base" },
    { id: "e8", source: "is_base", sourcePort: "true", target: "sync" },
    { id: "e9", source: "is_base", sourcePort: "false", target: "review" },
    { id: "e3", source: "review", sourcePort: "reviewed", target: "has_fixable" },
    { id: "e4", source: "has_fixable", sourcePort: "true", target: "fix_all" },
    { id: "e5", source: "is_answer", sourcePort: "true", target: "fix_answers" },
  ],
};

/** Filled in under a copy's stored parameters, a fresh object for each entry. */
const paramDefaults = (): Record<string, unknown> => structuredClone(githubAutomationParamDefaults);

export const reviewPrs: BundledAutomation = {
  key: KEYS.reviewPrs,
  version: 4,
  name: "Review new PRs",
  summary: "Reviews each new commit on a pull request and asks you about anything that needs a person.",
  tags: ["github"],
  agents: [KEYS.reviewer, KEYS.fixer],
  graph: reviewPrsGraph,
  paramDefaults: paramDefaults(),
};

export const reviewFixPrs: BundledAutomation = {
  key: KEYS.reviewFixPrs,
  version: 4,
  name: "Review and fix PRs",
  summary:
    "Reviews each new commit, opens a small PR with fixes for the minor findings, and asks you about the rest.",
  tags: ["github"],
  agents: [KEYS.reviewer, KEYS.fixer],
  graph: reviewFixPrsGraph,
  paramDefaults: paramDefaults(),
};

export const reviewResolvePrs: BundledAutomation = {
  key: KEYS.reviewResolvePrs,
  version: 7,
  name: "Review and fix issues",
  summary:
    "Reviews each new commit and fixes what it finds, with tests and checks. Asks you only about architecture and product, on the pull request, and goes on when you answer.",
  tags: ["github"],
  agents: [KEYS.reviewer, KEYS.fixer],
  graph: reviewResolvePrsGraph,
  paramDefaults: paramDefaults(),
};

export const bundle: Bundle = { automations: [reviewPrs, reviewFixPrs, reviewResolvePrs] };
