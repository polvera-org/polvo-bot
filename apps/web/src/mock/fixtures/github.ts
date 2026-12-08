import {
  GITHUB_BUNDLE_KEYS,
  GITHUB_ESCALATE_PORTS,
  GITHUB_FIX_PORTS,
  GITHUB_NODE_TYPES,
  GITHUB_PLUGIN_ID,
  GITHUB_REVIEW_PORTS,
  githubCommentInput,
  githubCommentOutput,
  githubEscalateNodeConfig,
  githubEscalateNodeOutput,
  githubFixBranch,
  githubFixNodeConfig,
  githubFixNodeOutput,
  githubLabelInput,
  githubLabelOutput,
  githubListPrsInput,
  githubListPrsOutput,
  githubPullRequestPayload,
  githubPullRequestTriggerConfig,
  githubRepoSettingsDefaults,
  githubReviewNodeConfig,
  githubReviewNodeOutput,
  paramsOf,
  type AutomationEdge,
  type AutomationNode,
  type GithubAutomationParams,
  type GithubConnectionDto,
  type GithubPoll,
  type GithubRepoSettings,
  type GithubRunDto,
  type JsonSchema,
  type NodeTypeInfo,
  type OutputField,
  type PluginManifest,
} from "@polvo/shared";

import type { AutomationRow, AutomationRunRow } from "../types";
import { AGENT } from "./ids";

/**
 * The GitHub plugin's mock data (contract §9, `docs/plans/health-github.contract.md`). Nothing
 * here is seeded: the GitHub domain builds a space's state the first time it is asked, from the
 * scenario the plugin's runtime row names, and builds it again when the scenario changes ("Demo
 * states" on the GitHub screen, or connecting and disconnecting).
 *
 * The managed automations are real rows in the automations table, with their bundled original in
 * `automationSources`, so "Custom automation" is the same edited-or-not test the automations
 * screens use, and every link opens a real automation.
 */

export const GITHUB_SCENARIOS = [
  { id: "no_token", label: "Not connected" },
  { id: "ok", label: "Connected, 3 repos" },
  { id: "escalated", label: "A run needs you" },
  { id: "expiring", label: "Token expires soon" },
  { id: "scopes_missing", label: "Token misses a permission" },
  { id: "actions_missing", label: "Review loop waits for Actions: Read" },
  { id: "expired", label: "Token expired" },
  { id: "invalid", label: "Token not accepted" },
  { id: "daily_limit", label: "Daily limit reached" },
  { id: "many_repos", label: "Connected, 14 repos" },
] as const;
export type GithubScenario = (typeof GITHUB_SCENARIOS)[number]["id"];
export const isGithubScenario = (s: unknown): s is GithubScenario =>
  GITHUB_SCENARIOS.some((x) => x.id === s);

/** The server's prefilled token page (plugin-github `TOKEN_PAGE_URL`). */
export const GITHUB_TOKEN_PAGE =
  "https://github.com/settings/personal-access-tokens/new?name=polvo-bot&description=polvo+reviews+and+fixes&contents=write&pull_requests=write&issues=write&metadata=read&statuses=read&actions=write&organization_projects=write";
const BOT = {
  login: "polvo-bot",
  userId: 1234567,
  avatarUrl: "https://avatars.githubusercontent.com/u/1234567?v=4",
};

// ---------- the manifest and the node types ----------

/** The node types the plugin registers, as the editor catalog lists them. */
type Zodish = { toJSONSchema: (p?: { io?: "input" | "output"; unrepresentable?: "any" }) => unknown };
const schemaOf = (s: Zodish, io: "input" | "output") =>
  s.toJSONSchema({ io, unrepresentable: "any" }) as JsonSchema;
function outputsOf(schema: JsonSchema): OutputField[] {
  const props = (schema.properties ?? {}) as Record<string, { type?: unknown; description?: unknown }>;
  return Object.entries(props).map(([path, p]) => ({
    path,
    type: typeof p.type === "string" ? p.type : Array.isArray(p.type) ? String(p.type[0]) : "string",
    ...(typeof p.description === "string" ? { description: p.description } : {}),
  }));
}

interface NodeSpec {
  type: string;
  kind: "trigger" | "action";
  label: string;
  description: string;
  category: NodeTypeInfo["category"];
  ports: readonly string[];
  config: Zodish;
  output: Zodish;
  retries: number;
  timeoutMs: number;
  mayAskApproval: boolean;
}

const NODE_SPECS: NodeSpec[] = [
  {
    type: GITHUB_NODE_TYPES.pullRequest,
    kind: "trigger",
    label: "A pull request changes",
    description: "Starts when a pull request opens, gets a new commit or is ready for review.",
    category: "trigger",
    ports: ["out"],
    config: githubPullRequestTriggerConfig,
    output: githubPullRequestPayload,
    retries: 0,
    timeoutMs: 120_000,
    mayAskApproval: false,
  },
  {
    type: GITHUB_NODE_TYPES.review,
    kind: "action",
    label: "Review a pull request",
    description: "The Reviewer reads the change and posts one review comment on GitHub.",
    category: "agent",
    ports: GITHUB_REVIEW_PORTS,
    config: githubReviewNodeConfig,
    output: githubReviewNodeOutput,
    retries: 0,
    timeoutMs: 45 * 60_000,
    mayAskApproval: false,
  },
  {
    type: GITHUB_NODE_TYPES.fix,
    kind: "action",
    label: "Fix findings",
    description: "Opens a small pull request with fixes, on top of the one that was reviewed.",
    category: "agent",
    ports: GITHUB_FIX_PORTS,
    config: githubFixNodeConfig,
    output: githubFixNodeOutput,
    retries: 0,
    timeoutMs: 60 * 60_000,
    mayAskApproval: false,
  },
  {
    type: GITHUB_NODE_TYPES.escalate,
    kind: "action",
    label: "Ask me about findings",
    description: "Marks the pull request for a person and waits for your OK before fixing more.",
    category: "message",
    ports: GITHUB_ESCALATE_PORTS,
    config: githubEscalateNodeConfig,
    output: githubEscalateNodeOutput,
    retries: 2,
    timeoutMs: 120_000,
    mayAskApproval: true,
  },
  {
    type: GITHUB_NODE_TYPES.comment,
    kind: "action",
    label: "Comment on a pull request",
    description: "Posts a comment, after you say yes.",
    category: "message",
    ports: ["out"],
    config: githubCommentInput,
    output: githubCommentOutput,
    retries: 0,
    timeoutMs: 120_000,
    mayAskApproval: true,
  },
  {
    type: GITHUB_NODE_TYPES.label,
    kind: "action",
    label: "Label a pull request",
    description: "Adds or removes labels, after you say yes.",
    category: "tool",
    ports: ["out"],
    config: githubLabelInput,
    output: githubLabelOutput,
    retries: 0,
    timeoutMs: 120_000,
    mayAskApproval: true,
  },
  {
    type: GITHUB_NODE_TYPES.listPrs,
    kind: "action",
    label: "List pull requests",
    description: "Reads the open (or closed) pull requests of a repository.",
    category: "tool",
    ports: ["out"],
    config: githubListPrsInput,
    output: githubListPrsOutput,
    retries: 2,
    timeoutMs: 120_000,
    mayAskApproval: false,
  },
];

let nodeTypesMemo: NodeTypeInfo[] | null = null;
/** The plugin's step types for the automations editor (built once, from the shared schemas). */
export function githubNodeTypes(): NodeTypeInfo[] {
  nodeTypesMemo ??= NODE_SPECS.map((s) => {
    const outputSchema = schemaOf(s.output, "output");
    return {
      type: s.type,
      kind: s.kind,
      pluginId: GITHUB_PLUGIN_ID,
      pluginName: "GitHub",
      label: s.label,
      description: s.description,
      category: s.category,
      ports: [...s.ports],
      policy: { retries: s.retries, backoffMs: 5000, timeoutMs: s.timeoutMs, onFailure: "stop" },
      configSchema: schemaOf(s.config, "input"),
      outputSchema,
      outputs: outputsOf(outputSchema),
      mayAskApproval: s.mayAskApproval,
    };
  });
  return nodeTypesMemo;
}

export const githubManifest: PluginManifest = {
  id: GITHUB_PLUGIN_ID,
  name: "GitHub",
  version: "1.0.0",
  summary: "Reviews and small fixes on your pull requests.",
  description:
    "Connects a bot account on GitHub. A Reviewer agent reads each new commit on a pull request, posts one review, fixes the small things in a pull request of its own when you let it, and asks you about the rest. It all runs as automations you can open and change.",
  provides: ["automation_node", "tool_provider", "bundled_content"],
  abilities: [
    "Review new commits on your pull requests and post one comment each time.",
    "Open a small pull request with fixes for the minor findings.",
    "Ask you before anything that needs a person.",
  ],
  needs: ["A GitHub bot account with access to your repositories, and its token."],
  requires: [],
  contributes: {
    harnesses: [],
    channels: [],
    automationNodes: NODE_SPECS.map((s) => ({
      type: s.type,
      kind: s.kind,
      label: s.label,
      description: s.description,
      pluginId: GITHUB_PLUGIN_ID,
    })),
    tools: [
      {
        name: "github_list_prs",
        label: "List pull requests",
        description: "Reads the open pull requests of a repository.",
      },
      {
        name: "github_comment",
        label: "Comment on a pull request",
        description: "Posts a comment, after you say yes.",
      },
      {
        name: "github_label",
        label: "Label a pull request",
        description: "Adds or removes labels, after you say yes.",
      },
      {
        name: "github_review_pr",
        label: "Review a pull request",
        description: "Asks the Reviewer to review one pull request, after you say yes.",
      },
    ],
    bundles: [],
  },
  settings: {
    fields: [
      {
        key: "token",
        kind: "secret",
        label: "Bot account token",
        help: `The bot account's fine-grained token. Easier on the GitHub screen (/settings/github), which checks it first. Make one on GitHub's token page: ${GITHUB_TOKEN_PAGE}`,
        required: true,
        credentialType: "bearer",
      },
    ],
    actions: [],
  },
  needsCredentials: [],
};

// ---------- the bundled graphs (contract §4), with the parameters filled in ----------

export type ManagedKind = "review" | "review_fix" | "review_resolve";
export const MANAGED_KEY: Record<ManagedKind, string> = {
  review: GITHUB_BUNDLE_KEYS.reviewPrs,
  review_fix: GITHUB_BUNDLE_KEYS.reviewFixPrs,
  review_resolve: GITHUB_BUNDLE_KEYS.reviewResolvePrs,
};
export const MANAGED_NAME: Record<ManagedKind, string> = {
  review: "Review new PRs",
  review_fix: "Review and fix PRs",
  review_resolve: "Review and fix issues",
};
export const MANAGED_DESCRIPTION: Record<ManagedKind, string> = {
  review: "Reviews each new commit on a pull request and asks you about anything that needs a person.",
  review_fix:
    "Reviews each new commit, opens a small PR with fixes for the minor findings, and asks you about the rest.",
  review_resolve:
    "Reviews each new commit and fixes what it finds, with tests and checks. Asks you only about architecture and product, on the pull request, and goes on when you answer.",
};

/** GitHub users the mock knows, for the answerers field: anyone else is "no such user". */
export const GITHUB_MOCK_USERS = [
  { id: 1001, login: "nicolas" },
  { id: 1002, login: "ana-lima" },
  { id: 1003, login: "polvo-bot" },
];

/** What the mock's repos' package.json scripts suggest as checks (`check-suggestions`). */
export const GITHUB_MOCK_SUGGESTIONS: Record<string, string[]> = {
  "polvera-org/polvo-bot": ["pnpm build", "pnpm lint", "pnpm typecheck", "pnpm test"],
  "polvera-org/site": ["npm run build", "npm test"],
};

const gNode = (
  id: string,
  type: string,
  label: string,
  config: Record<string, unknown>,
  x: number,
  y = 0,
): AutomationNode => ({
  id,
  type,
  kind: type === GITHUB_NODE_TYPES.pullRequest ? "trigger" : "action",
  label,
  config,
  position: { x, y },
});

/** "Review and fix issues" for one repo, as the plugin's bundle has it (`bundle.ts`). */
function resolveGraph(
  p: GithubAutomationParams,
  agentId: string,
): { nodes: AutomationNode[]; edges: AutomationEdge[] } {
  const fix = {
    agentId,
    harness: p.harness,
    fixesPerDay: p.fixesPerDay,
    checks: p.checks,
    attempts: 4,
    landFixes: p.landFixes,
    checksMode: p.checksMode,
    noChecks: "refuse",
  };
  return {
    nodes: [
      gNode(
        "when",
        GITHUB_NODE_TYPES.pullRequest,
        "A pull request changes, or I answer",
        {
          repo: p.repo,
          events: ["opened", "new_commit", "ready_for_review", "answered"],
          answerers: p.answerers,
          onlyLabel: p.onlyLabel,
        },
        0,
      ),
      gNode(
        "is_answer",
        "core.branch",
        "Did I answer a question?",
        { left: "{{trigger.event}}", op: "eq", right: "answered" },
        240,
      ),
      gNode(
        "review",
        GITHUB_NODE_TYPES.review,
        "Review it",
        {
          repo: "{{trigger.repo}}",
          prNumber: "{{trigger.prNumber}}",
          headSha: "{{trigger.headSha}}",
          agentId,
          harness: p.harness,
          reviewsPerDay: p.reviewsPerDay,
          rubric: "autonomous",
          answerers: p.answerers,
        },
        480,
      ),
      gNode(
        "has_fixable",
        "core.branch",
        "Anything to fix?",
        { left: "{{nodes.review.output.fixable}}", op: "gt", right: "0" },
        720,
      ),
      gNode(
        "fix_all",
        GITHUB_NODE_TYPES.fix,
        "Fix what the review found",
        { ...fix, reviewId: "{{nodes.review.output.reviewId}}", findings: "all" },
        960,
      ),
      gNode(
        "fix_answers",
        GITHUB_NODE_TYPES.fix,
        "Fix what I answered",
        {
          ...fix,
          reviewId: "{{trigger.reviewId}}",
          findings: "answered",
          headSha: "{{trigger.headSha}}",
          questionIds: "{{trigger.questionIds}}",
        },
        480,
        160,
      ),
    ],
    edges: [
      { id: "e1", source: "when", target: "is_answer" },
      { id: "e2", source: "is_answer", sourcePort: "false", target: "review" },
      { id: "e3", source: "review", sourcePort: "reviewed", target: "has_fixable" },
      { id: "e4", source: "has_fixable", sourcePort: "true", target: "fix_all" },
      { id: "e5", source: "is_answer", sourcePort: "true", target: "fix_answers" },
    ],
  };
}

/** A managed automation for one repo, as `installInstance` renders it. */
export function githubGraph(
  kind: ManagedKind,
  p: GithubAutomationParams,
  agentId: string,
): { nodes: AutomationNode[]; edges: AutomationEdge[] } {
  if (kind === "review_resolve") return resolveGraph(p, agentId);
  const reviewId = "{{nodes.review.output.reviewId}}";
  const nodes: AutomationNode[] = [
    gNode("when", GITHUB_NODE_TYPES.pullRequest, "A pull request changes", { repo: p.repo, onlyLabel: p.onlyLabel }, 0),
    gNode(
      "review",
      GITHUB_NODE_TYPES.review,
      "Review it",
      {
        repo: "{{trigger.repo}}",
        prNumber: "{{trigger.prNumber}}",
        headSha: "{{trigger.headSha}}",
        agentId,
        harness: p.harness,
        reviewsPerDay: p.reviewsPerDay,
        answerers: p.answerers,
      },
      240,
    ),
    gNode(
      "has_human",
      "core.branch",
      "Anything for me?",
      { left: "{{nodes.review.output.needsHuman}}", op: "gt", right: "0" },
      480,
    ),
    gNode("escalate", GITHUB_NODE_TYPES.escalate, "Ask me", { reviewId }, 720),
    gNode(
      "fix_ok",
      GITHUB_NODE_TYPES.fix,
      "Fix what I approved",
      {
        reviewId,
        findings: "approved",
        agentId,
        harness: p.harness,
        fixesPerDay: p.fixesPerDay,
        checks: p.checks,
      },
      960,
    ),
  ];
  const edges: AutomationEdge[] = [
    { id: "e1", source: "when", target: "review" },
    { id: "e2", source: "review", sourcePort: "reviewed", target: "has_human" },
    { id: "e3", source: "has_human", sourcePort: "true", target: "escalate" },
    { id: "e4", source: "escalate", sourcePort: "approved", target: "fix_ok" },
  ];
  if (kind === "review_fix") {
    nodes.push(
      gNode(
        "has_minor",
        "core.branch",
        "Small things to fix?",
        { left: "{{nodes.review.output.minor}}", op: "gt", right: "0" },
        480,
        160,
      ),
      gNode(
        "fix_minor",
        GITHUB_NODE_TYPES.fix,
        "Fix the small things",
        {
          reviewId,
          findings: "minor",
          agentId,
          harness: p.harness,
          fixesPerDay: p.fixesPerDay,
          checks: p.checks,
        },
        720,
        160,
      ),
    );
    edges.push(
      { id: "e5", source: "review", sourcePort: "reviewed", target: "has_minor" },
      { id: "e6", source: "has_minor", sourcePort: "true", target: "fix_minor" },
    );
  }
  return { nodes, edges };
}

// ---------- a space's GitHub state ----------

export interface GhRepoRow {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  canPush: boolean;
  archived: boolean;
  settings: GithubRepoSettings;
  /** The managed automation of each kind, once installed. Never deleted, only switched off. */
  managed: Partial<Record<ManagedKind, string>>;
  /** The managed kind that was enabled last: the one whose edits make the row custom. */
  lastManaged: ManagedKind | null;
  /** Hand-built automations watching this repo. */
  others: string[];
  workspaceId: string | null;
  lastPoll: GithubPoll | null;
  nextPollAt: string | null;
}

export interface GhStateRow {
  /** The space id. */
  id: string;
  spaceId: string;
  scenario: GithubScenario;
  connection: GithubConnectionDto;
  paused: boolean;
  repos: GhRepoRow[];
  /** The ledger, newest first. */
  runs: GithubRunDto[];
  /** Today's counters per repo. */
  usage: Record<string, { reviews: number; fixes: number }>;
  rateLimit: { limit: number; remaining: number; resetsAt: string } | null;
  /** Rows this state put in the automations tables, removed when the scenario changes. */
  automationIds: string[];
  automationRunIds: string[];
  /** When the scenario was built: runs in flight move on from here. */
  builtAt: string;
}

/** The bundled original of a managed automation, in the automations domain's own table. */
export interface GhSourceRow {
  id: string;
  spaceId: string;
  plugin: string;
  key: string;
  installedVersion: number;
  name: string;
  nodes: AutomationNode[];
  edges: AutomationEdge[];
}

export interface GhScenarioBuild {
  state: GhStateRow;
  automations: AutomationRow[];
  sources: GhSourceRow[];
  automationRuns: AutomationRunRow[];
}

const MIN = 60_000;
const at = (now: number, minutes: number) => new Date(now + minutes * MIN).toISOString();
/** A 40-hex commit id, stable per n. */
export const fakeSha = (n: number) => (n * 2654435761).toString(16).padStart(8, "0").slice(-8).repeat(5);

export function connectionFor(scenario: GithubScenario, now: number): GithubConnectionDto {
  const base = {
    tokenPageUrl: GITHUB_TOKEN_PAGE,
    checkedAt: at(now, -2),
    tokenKind: "fine_grained" as const,
    login: BOT.login,
    userId: BOT.userId,
    avatarUrl: BOT.avatarUrl,
    scopes: [
      { permission: "metadata" as const, access: "read" as const },
      { permission: "contents" as const, access: "write" as const },
      { permission: "pull_requests" as const, access: "write" as const },
      { permission: "issues" as const, access: "write" as const },
      { permission: "statuses" as const, access: "read" as const },
      { permission: "actions" as const, access: "read" as const },
    ],
    missing: [],
    loopMissing: [],
    expiresAt: at(now, 60 * 24 * 60),
  };
  switch (scenario) {
    case "no_token":
      return {
        ...base,
        status: "missing",
        message: "No token yet.",
        login: null,
        userId: null,
        avatarUrl: null,
        tokenKind: null,
        scopes: [],
        expiresAt: null,
        checkedAt: null,
      };
    case "expiring":
      return {
        ...base,
        status: "expiring",
        expiresAt: at(now, 3 * 24 * 60),
        message: "Connected as polvo-bot. The token expires in 3 days.",
        fix: "Make a new token for polvo-bot with the same permissions and paste it here before then.",
      };
    case "scopes_missing":
      return {
        ...base,
        status: "insufficient_scopes",
        scopes: base.scopes.map((s) =>
          s.permission === "contents" ? { ...s, access: "read" as const } : s,
        ),
        missing: [{ permission: "contents", access: "write" }],
        message: "Connected as polvo-bot, but the token can only read code, so it can't open fix PRs.",
        fix: "On GitHub, edit the token and set Contents to Read and write. Then check again.",
      };
    // The token works, so the state is Connected; GitHub refused the workflow runs (issue #57).
    case "actions_missing":
      return {
        ...base,
        status: "ok",
        scopes: base.scopes.map((s) =>
          s.permission === "actions" ? { ...s, access: "none" as const } : s,
        ),
        loopMissing: [{ permission: "actions", access: "read" }],
        message: "Connected as polvo-bot. The token expires in 60 days.",
        fix: "On GitHub, give the token Actions: Read, then check again.",
      };
    case "expired":
      return {
        ...base,
        status: "expired",
        expiresAt: at(now, -24 * 60),
        message: "The token for polvo-bot ran out yesterday. Nothing is reviewed until it's replaced.",
        fix: "Make a new token for polvo-bot with the same permissions and paste it below.",
      };
    case "invalid":
      return {
        ...base,
        status: "invalid",
        login: null,
        userId: null,
        avatarUrl: null,
        scopes: [],
        expiresAt: null,
        message: "GitHub didn't accept the saved token. It may have been deleted or mistyped.",
        fix: "Make a new token for the bot account and paste it below.",
      };
    default:
      return { ...base, status: "ok", message: "Connected as polvo-bot. The token expires in 60 days." };
  }
}

const poll = (now: number, agoSec: number, openPrs: number): GithubPoll => ({
  at: new Date(now - agoSec * 1000).toISOString(),
  outcome: "ok",
  openPrs,
  message: null,
});

interface RunSpec {
  n: number;
  repo: string;
  pr: number;
  title: string;
  kind: GithubRunDto["kind"];
  state: GithubRunDto["state"];
  reason?: GithubRunDto["reason"];
  message?: string;
  minor?: number;
  needsHuman?: number;
  fromFork?: boolean;
  minutesAgo: number;
  harness?: GithubRunDto["harness"];
  automationId: string | null;
  automationRunId?: string | null;
  approvalId?: string | null;
  reviewRunId?: string | null;
}

/** Ids for one build: the same key gives the same id, and every space gets its own. */
type Ids = (key: string) => string;
function idSource(uuid: () => string): Ids {
  const seen = new Map<string, string>();
  return (key) => {
    let id = seen.get(key);
    if (!id) {
      id = uuid();
      seen.set(key, id);
    }
    return id;
  };
}

function run(now: number, ids: Ids, s: RunSpec): GithubRunDto {
  const sha = fakeSha(s.n + s.pr * 31);
  const prUrl = `https://github.com/${s.repo}/pull/${s.pr}`;
  const done = !["queued", "running"].includes(s.state);
  const started = s.state === "queued" ? null : at(now, -s.minutesAgo);
  const posted = s.state === "posted" || s.state === "escalated" || s.state === "fixed";
  const fixPrNumber = 100 + s.n;
  return {
    id: ids(`run:${s.n}`),
    repo: s.repo,
    prNumber: s.pr,
    prTitle: s.title,
    prUrl,
    headSha: sha,
    fromFork: s.fromFork ?? false,
    kind: s.kind,
    state: s.state,
    reason: s.reason ?? null,
    message: s.message ?? null,
    source: "automation",
    harness: s.harness ?? "claude",
    findings: { minor: s.minor ?? 0, needsHuman: s.needsHuman ?? 0 },
    links: {
      review:
        s.kind === "review" && posted ? `${prUrl}#pullrequestreview-${900000 + s.n}` : null,
      fixPr:
        s.kind === "fix" && s.state === "fixed"
          ? `https://github.com/${s.repo}/pull/${fixPrNumber}`
          : null,
      sessionId: s.state === "skipped" || s.state === "queued" ? null : ids(`session:${s.n}`),
      approvalId: s.approvalId ?? null,
      automationId: s.automationId,
      automationRunId: s.automationRunId ?? null,
    },
    reviewRunId: s.reviewRunId ?? null,
    fixBranch: s.kind === "fix" && s.state === "fixed" ? githubFixBranch(s.pr, sha) : null,
    costUsd: done && s.state !== "skipped" ? Math.round((0.08 + s.n * 0.013) * 100) / 100 : null,
    createdAt: at(now, -s.minutesAgo - 1),
    startedAt: started,
    finishedAt: done ? at(now, -s.minutesAgo + 3) : null,
  };
}

const settingsOf = (patch: Partial<GithubRepoSettings>): GithubRepoSettings => ({
  ...githubRepoSettingsDefaults,
  ...patch,
});

const MORE_REPOS = [
  "polvera-org/brand-engine",
  "polvera-org/zine",
  "polvera-org/book",
  "polvera-org/moodboard",
  "polvera-org/lessons",
  "polvera-org/engine-tuner",
  "polvera-org/infra",
  "polvera-org/handbook",
  "nicolas/notes",
  "nicolas/talks",
  "nicolas/sandbox",
];

/** Everything a scenario puts in the store for one space. */
export function buildScenario(
  spaceId: string,
  scenario: GithubScenario,
  opts: { now?: number; uuid: () => string; agentId?: string },
): GhScenarioBuild {
  const now = opts.now ?? Date.now();
  const ids = idSource(opts.uuid);
  const ghRunId = (n: number) => ids(`run:${n}`);
  const ghAutomationId = (n: number) => ids(`automation:${n}`);
  const ghWorkspaceId = (n: number) => ids(`workspace:${n}`);
  const connection = connectionFor(scenario, now);
  const connected = scenario !== "no_token";
  const agentId = opts.agentId ?? AGENT.polReview;

  const automations: AutomationRow[] = [];
  const sources: GhSourceRow[] = [];
  const automationRuns: AutomationRunRow[] = [];

  /** Installs a managed automation for a repo; `edit` changes it after install (custom). */
  const install = (
    n: number,
    kind: ManagedKind,
    repo: string,
    s: GithubRepoSettings,
    enabled: boolean,
    edit?: (g: { nodes: AutomationNode[]; edges: AutomationEdge[] }) => void,
  ) => {
    const id = ghAutomationId(n);
    const g = githubGraph(kind, paramsOf(repo, s), agentId);
    const name = `${MANAGED_NAME[kind]} · ${repo}`;
    sources.push({
      id,
      spaceId,
      plugin: GITHUB_PLUGIN_ID,
      key: MANAGED_KEY[kind],
      installedVersion: 1,
      name,
      nodes: structuredClone(g.nodes),
      edges: structuredClone(g.edges),
    });
    edit?.(g);
    automations.push({
      id,
      spaceId,
      name,
      description: MANAGED_DESCRIPTION[kind],
      enabled,
      nodes: g.nodes,
      edges: g.edges,
      installedBy: GITHUB_PLUGIN_ID,
      marketEntryId: null,
      lastRunAt: at(now, -12),
      lastRunStatus: "succeeded",
      createdAt: at(now, -9 * 24 * 60),
      updatedAt: at(now, -2 * 24 * 60),
      dailyCapMicrousd: null,
      version: 1,
    });
    return id;
  };

  const repos: GhRepoRow[] = [];
  const runs: GithubRunDto[] = [];
  const usage: GhStateRow["usage"] = {};

  if (connected) {
    // polvera-org/polvo-bot: Review and fix, managed and unedited.
    const botSettings = settingsOf({
      autoReview: true,
      autoFix: true,
      fixMode: "small",
      checks: ["pnpm turbo run build"],
    });
    const botAuto = install(1, "review_fix", "polvera-org/polvo-bot", botSettings, true);
    repos.push({
      fullName: "polvera-org/polvo-bot",
      private: true,
      defaultBranch: "main",
      canPush: true,
      archived: false,
      settings: botSettings,
      managed: { review_fix: botAuto },
      lastManaged: "review_fix",
      others: [],
      workspaceId: ghWorkspaceId(1),
      lastPoll: poll(now, 40, 3),
      nextPollAt: at(now, 0.33),
    });

    // polvera-org/site: Review new PRs, edited by hand; plus one automation built by hand.
    const siteSettings = settingsOf({ autoReview: true });
    const siteAuto = install(2, "review", "polvera-org/site", siteSettings, true, (g) => {
      const review = g.nodes.find((x) => x.id === "review");
      if (review) {
        review.label = "Review it, big diffs too";
        review.config = { ...review.config, maxDiffLines: 8000 };
      }
    });
    const labelDocs = ghAutomationId(3);
    automations.push({
      id: labelDocs,
      spaceId,
      name: "Label docs PRs",
      description: "Adds the docs label to pull requests that only touch the docs folder.",
      enabled: true,
      nodes: [
        gNode("when", GITHUB_NODE_TYPES.pullRequest, "A pull request changes", {
          repo: "polvera-org/site",
        }, 0),
        gNode("label", GITHUB_NODE_TYPES.label, "Label it docs", {
          repo: "{{trigger.repo}}",
          prNumber: "{{trigger.prNumber}}",
          add: ["docs"],
        }, 240),
      ],
      edges: [{ id: "e1", source: "when", target: "label" }],
      installedBy: null,
      marketEntryId: null,
      lastRunAt: at(now, -3 * 60),
      lastRunStatus: "succeeded",
      createdAt: at(now, -5 * 24 * 60),
      updatedAt: at(now, -5 * 24 * 60),
      dailyCapMicrousd: null,
      version: 1,
    });
    repos.push({
      fullName: "polvera-org/site",
      private: false,
      defaultBranch: "main",
      canPush: true,
      archived: false,
      settings: siteSettings,
      managed: { review: siteAuto },
      lastManaged: "review",
      others: [labelDocs],
      workspaceId: ghWorkspaceId(2),
      lastPoll: poll(now, 75, 1),
      nextPollAt: at(now, 0.5),
    });

    // nicolas/dotfiles: nothing on, and the bot can only read it.
    repos.push({
      fullName: "nicolas/dotfiles",
      private: true,
      defaultBranch: "main",
      canPush: false,
      archived: false,
      settings: settingsOf({}),
      managed: {},
      lastManaged: null,
      others: [],
      workspaceId: null,
      lastPoll: null,
      nextPollAt: null,
    });

    if (scenario === "many_repos")
      MORE_REPOS.forEach((fullName, i) =>
        repos.push({
          fullName,
          private: i % 3 !== 0,
          defaultBranch: "main",
          canPush: !fullName.startsWith("nicolas/"),
          archived: fullName === "polvera-org/moodboard",
          settings: settingsOf({}),
          managed: {},
          lastManaged: null,
          others: [],
          workspaceId: null,
          lastPoll: null,
          nextPollAt: null,
        }),
      );

    const bot = "polvera-org/polvo-bot";
    const site = "polvera-org/site";
    const specs: RunSpec[] = [
      {
        n: 1,
        repo: bot,
        pr: 47,
        title: "Add the GitHub settings screen",
        kind: "review",
        state: "queued",
        minutesAgo: 0,
        automationId: botAuto,
      },
      {
        n: 2,
        repo: site,
        pr: 18,
        title: "New pricing page",
        kind: "review",
        state: "running",
        minutesAgo: 2,
        automationId: siteAuto,
      },
      {
        n: 3,
        repo: bot,
        pr: 45,
        title: "Pin the harness version",
        kind: "review",
        state: "posted",
        message: "Looks good. Two small things, fixed in a PR of their own.",
        minor: 2,
        minutesAgo: 25,
        automationId: botAuto,
      },
      {
        n: 4,
        repo: bot,
        pr: 45,
        title: "Pin the harness version",
        kind: "fix",
        state: "fixed",
        message: "Fixed both small things. The build passed.",
        minor: 2,
        minutesAgo: 20,
        automationId: botAuto,
        reviewRunId: ghRunId(3),
      },
      {
        n: 5,
        repo: bot,
        pr: 46,
        title: "[auto-fix] findings in #45",
        kind: "review",
        state: "skipped",
        reason: "own_commit",
        message: "This is polvo's own fix PR, so it isn't reviewed again.",
        minutesAgo: 19,
        automationId: botAuto,
      },
      {
        n: 6,
        repo: bot,
        pr: 43,
        title: "Typo in README",
        kind: "fix",
        state: "skipped",
        reason: "fork",
        message: "This PR comes from a fork, so it gets a review only.",
        fromFork: true,
        minutesAgo: 70,
        automationId: botAuto,
        reviewRunId: ghRunId(11),
      },
      {
        n: 11,
        repo: bot,
        pr: 43,
        title: "Typo in README",
        kind: "review",
        state: "posted",
        message: "One small thing. This PR comes from a fork, so polvo only reviews it.",
        minor: 1,
        fromFork: true,
        minutesAgo: 72,
        automationId: botAuto,
      },
    ];
    // Older runs, so the list has a second page.
    for (let i = 0; i < 6; i++)
      specs.push({
        n: 20 + i,
        repo: i % 2 ? site : bot,
        pr: 30 + i,
        title: ["Update dependencies", "Tidy the logger", "Docs: setup", "Faster tests", "Rename a flag", "Split the router"][i] ?? "Change",
        kind: "review",
        state: "posted",
        message: "Looks good. Nothing to add.",
        minutesAgo: 60 * 24 * (i + 1),
        automationId: i % 2 ? siteAuto : botAuto,
      });

    if (scenario === "escalated") {
      const autoRun = ids("automation-run:1");
      const approvalId = ids("approval:1");
      const started = at(now, -9);
      specs.unshift(
        {
          n: 7,
          repo: bot,
          pr: 44,
          title: "Let agents push to main",
          kind: "review",
          state: "escalated",
          reason: "needs_human",
          message: "Two small things, and one change that needs you: it lets agents push to main.",
          minor: 2,
          needsHuman: 1,
          minutesAgo: 8,
          automationId: botAuto,
          automationRunId: autoRun,
          approvalId,
        },
        {
          n: 8,
          repo: bot,
          pr: 44,
          title: "Let agents push to main",
          kind: "fix",
          state: "fixed",
          message: "Fixed the two small things.",
          minor: 2,
          minutesAgo: 6,
          automationId: botAuto,
          automationRunId: autoRun,
          reviewRunId: ghRunId(7),
        },
        {
          n: 9,
          repo: bot,
          pr: 42,
          title: "Move the config loader",
          kind: "fix",
          state: "escalated",
          reason: "checks_failed",
          message: "The fix broke the build, so nothing was pushed. The finding goes to you instead.",
          minor: 1,
          minutesAgo: 50,
          automationId: botAuto,
          reviewRunId: ghRunId(3),
        },
      );
      const step = (
        nodeId: string,
        status: AutomationRunRow["nodes"][number]["status"],
        summary: string | null,
        extra: Partial<AutomationRunRow["nodes"][number]> = {},
      ): AutomationRunRow["nodes"][number] => ({
        nodeId,
        status,
        startedAt: status === "pending" ? null : started,
        finishedAt: status === "succeeded" ? started : null,
        summary,
        error: null,
        sessionId: null,
        ...extra,
      });
      automationRuns.push({
        id: autoRun,
        spaceId,
        automationId: botAuto,
        status: "running",
        trigger: GITHUB_PLUGIN_ID,
        startedAt: started,
        finishedAt: null,
        nodes: [
          step("when", "succeeded", "polvera-org/polvo-bot#44 got a new commit"),
          step("review", "succeeded", "2 small things, 1 for you"),
          step("has_human", "succeeded", "Yes"),
          step("escalate", "waiting", "Fix on polvera-org/polvo-bot#44? It lets agents push to main.", {
            waitingFor: "approval",
          }),
          step("fix_ok", "pending", null),
          step("has_minor", "succeeded", "Yes"),
          step("fix_minor", "succeeded", "Opened a fix PR"),
        ],
      });
    }

    if (scenario === "daily_limit")
      specs.unshift({
        n: 10,
        repo: bot,
        pr: 48,
        title: "Bump the engine",
        kind: "review",
        state: "skipped",
        reason: "daily_cap",
        message: "Today's 20 reviews for this repo are used. More tomorrow.",
        minutesAgo: 1,
        automationId: botAuto,
      });

    // Only the newest runs are in flight in the plain connected scenarios.
    const settled = scenario === "daily_limit" || scenario === "expired" || scenario === "invalid";
    for (const s of specs) {
      if (settled && (s.state === "queued" || s.state === "running"))
        runs.push(
          run(now, ids, {
            ...s,
            state: "posted",
            message: "Looks good. Nothing to add.",
            minutesAgo: s.minutesAgo + 30,
          }),
        );
      else runs.push(run(now, ids, s));
    }
    runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    usage[bot] =
      scenario === "daily_limit" ? { reviews: 20, fixes: 5 } : { reviews: 6, fixes: 2 };
    usage[site] = { reviews: 2, fixes: 0 };
  }

  const state: GhStateRow = {
    id: spaceId,
    spaceId,
    scenario,
    connection,
    paused: false,
    repos,
    runs,
    usage,
    rateLimit: connected
      ? {
          limit: 5000,
          remaining: scenario === "daily_limit" ? 112 : 4870,
          resetsAt: at(now, 42),
        }
      : null,
    automationIds: automations.map((a) => a.id),
    automationRunIds: automationRuns.map((r) => r.id),
    builtAt: new Date(now).toISOString(),
  };
  return { state, automations, sources, automationRuns };
}
