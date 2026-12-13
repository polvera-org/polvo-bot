// The GitHub plugin: a bot account's token, the pull-request trigger and the review, escalate and
// fix steps, four tools, and the Reviewer with two ready-made automations that the repo switches
// install per repository (contract §1–4). Polling is the kernel's (G4); the screen is
// `/settings/github`, served by `apps/api/src/modules/github/github.routes.ts` through
// `GitHubControl`.
import { getGhIdentity, listGhRuns } from "@polvo/db/github";
import {
  definePlugin,
  evalSourceKey,
  ScorecardEvidenceSource,
  type Plugin,
  type PluginFacts,
  type PluginHealth,
  type SpaceContext,
  type ToolDef,
} from "@polvo/kernel";
import { GITHUB_PLUGIN_ID, type PluginSetupGuide } from "@polvo/shared";

import { bundle, KEYS } from "./bundle.js";
import { connectionDto, factsOf, TOKEN_PAGE_URL, TOKEN_SLOT } from "./connection.js";
import { createControl, GitHubControl } from "./control.js";
import { createLookup, GitHubLookup } from "./lookup.js";
import { LOG_HOSTS } from "./log-hosts.js";
import { createGithubEvalSource } from "./eval-source.js";
import { readScorecard } from "./scorecard.js";
import { createWork, GitHubWork } from "./work.js";
import { githubEnv, type GithubEnv } from "./env.js";
import { MARK_KEY_ENV, markKeyOf, type MarkKey } from "./mark.js";
import { buildNodes, type ScopeOf } from "./nodes.js";
import { shortError } from "./common.js";
import { hasToken, type PluginDeps, type Scope } from "./scope.js";
import { buildTools, finishLater } from "./tools.js";

export const GITHUB_EVENT = "github.run.changed";

const SERVICES = [
  "runs",
  "approvals",
  "audit",
  "budget",
  "redact",
  "bundled-agents",
  "managed-workspaces",
  "sandbox",
  "tools",
];

/** The screen and the token's permissions, for the plugins page. */
export const GITHUB_SETUP_GUIDE: PluginSetupGuide = {
  title: "Connect GitHub",
  intro:
    "polvo reviews pull requests as a bot account you own. Make a GitHub account for the bot, give it access to your repositories, and paste its token on the GitHub screen at `/settings/github`.",
  steps: [
    {
      title: "Make a bot account",
      body: "Sign up a separate GitHub account for the bot, for example yourname-polvo. Its comments and fix PRs carry its name, and polvo never reviews its own commits.",
    },
    {
      title: "Give it your repositories",
      body: "Add the bot account as a collaborator with write access on each repository it should review. In an organization, add it to a team instead.",
    },
    {
      title: "Make a token",
      body: "Signed in as the bot, open GitHub's token page (the link on the GitHub screen fills the permissions in). Choose the repositories, then copy the token. It starts with github_pat_.",
    },
    {
      title: "Paste it in polvo",
      body: "Open `/settings/github`, paste the token and choose Connect. polvo checks it with GitHub before saving it. Then switch on Auto review for a repository.",
    },
  ],
  scopes: [
    { scope: "Metadata: read", why: "List the repositories the bot can see." },
    { scope: "Pull requests: read and write", why: "Read pull requests and post one comment review." },
    { scope: "Issues: read and write", why: "Add the needs-human comment and label." },
    {
      scope: "Contents: read and write",
      why: "Read the code. Write is needed only for fixes, which go to a new branch, or onto a branch polvo made itself, never to yours.",
    },
  ],
  events: [],
  manifest: null,
};

/** Never called: the definitions are read for their names and words only. */
const inertScope: ScopeOf = () => null;

export const GITHUB_FACTS: PluginFacts = {
  abilities: [
    "Review each new commit on your pull requests, as one comment review from a bot account.",
    "Ask you about findings that need a person, here and on the pull request.",
    "Let your agents list pull requests, comment and label after you approve.",
  ],
  needs: [
    "A GitHub bot account with write access to the repositories, and its fine-grained token.",
    "The Claude plugin: reviews run on Claude only for now.",
  ],
  contributes() {
    const tools = buildTools(inertScope);
    const nodes = buildNodes(inertScope, new Map(tools.map((t) => [t.name, t])));
    return {
      harnesses: [],
      channels: [],
      tools: tools
        .filter((t) => !t.surface || t.surface.includes("agent"))
        .map((t) => ({ name: t.name, label: t.title, description: t.description })),
      automationNodes: nodes.map((n) => ({ type: n.type, kind: n.kind, label: n.label, description: n.description })),
      bundles: [...(bundle.automations ?? []), ...(bundle.agents ?? [])].map((e) => e.key),
    };
  },
  setupGuide: () => ({
    ...GITHUB_SETUP_GUIDE,
    steps: GITHUB_SETUP_GUIDE.steps.map((s) => ({ ...s })),
    scopes: (GITHUB_SETUP_GUIDE.scopes ?? []).map((s) => ({ ...s })),
  }),
};

export interface GithubPluginOptions {
  /** REST root. Default: `POLVO_GITHUB_API_BASE` from the host env, else GitHub. */
  apiBase?: string;
  /** Git root for clone URLs. Default: `POLVO_GITHUB_GIT_BASE`, else GitHub. */
  gitBase?: string;
  now?: () => Date;
  fetch?: typeof fetch;
  /** The install's loop-guard mark key (64 hex). Default: `POLVO_GITHUB_MARK_KEY` from the host env. */
  markKey?: string;
}

export function createGithubPlugin(o: GithubPluginOptions = {}): Plugin {
  const scopes = new Map<string, Scope>();
  let env: GithubEnv = githubEnv({}, { ...(o.apiBase ? { apiBase: o.apiBase } : {}), ...(o.gitBase ? { gitBase: o.gitBase } : {}) });
  let markKey: MarkKey = markKeyOf(o.markKey);
  const deps: PluginDeps = {
    now: o.now ?? (() => new Date()),
    env: () => env,
    markKey: (spaceId) => markKey(spaceId),
    ...(o.fetch ? { fetch: o.fetch } : {}),
  };
  const scopeOf: ScopeOf = (spaceId) => scopes.get(spaceId) ?? null;

  async function health(ctx: SpaceContext): Promise<PluginHealth> {
    const s = scopeOf(ctx.space.id);
    if (!s) return { status: "unavailable", message: "Not enabled." };
    if (!(await hasToken(s)))
      return { status: "unavailable", message: "No token yet. Connect the bot account on the GitHub screen (/settings/github)." };
    const detail: Record<string, string> = { "api base": env.apiBase };
    let row;
    try {
      row = await getGhIdentity(s.space);
    } catch (err) {
      return { status: "degraded", message: `Could not read the plugin's tables: ${shortError(err)}`, detail };
    }
    if (ctx.config.paused === true) detail.paused = "every repository";
    if (!row) return { status: "ok", message: "Token saved; not checked yet.", detail };
    const dto = connectionDto(factsOf(row), { now: deps.now(), needs: [], devMode: env.isolation === "none" });
    if (dto.loopMissing.length) detail["review loop"] = "waiting: the token lacks Actions: Read";
    if (dto.status === "invalid" || dto.status === "expired") return { status: "unavailable", message: dto.message, detail };
    if (dto.status === "expiring") return { status: "degraded", message: dto.message, detail };
    return { status: "ok", message: dto.message, detail };
  }

  /** Tool-started reviews whose run outlived the last process: finish them in the background. */
  async function recover(s: Scope): Promise<void> {
    const rows = await listGhRuns(s.space, { limit: 100 });
    for (const r of rows)
      if (r.kind === "review" && r.state === "running" && r.runId && !r.automationRunId) finishLater(s, r.id);
  }

  return definePlugin({
    manifest: {
      id: GITHUB_PLUGIN_ID,
      name: "GitHub",
      version: "0.1.0",
      apiVersion: 1,
      icon: "github-logo",
      summary: "Reviews your pull requests as a bot account and asks you about what needs a person.",
      description:
        "Connects a GitHub bot account. Switch on Auto review for a repository and the Reviewer reads each new commit on its pull requests, in a read-only sandbox, and posts one comment review. It never approves, requests changes or merges. With Fixes on Small things, the small findings are fixed in a separate pull request into the PR's own branch, and what needs a person comes to you as an approval and a needs-human label. With Everything it can, every finding is fixed with tests and the repository's checks, and only architecture and product questions are asked, in threads on the pull request. Never a fork's. The switches are ready-made automations you can open and edit. Set it up on the GitHub screen at /settings/github.",
      provides: ["tool_provider", "automation_node", "bundled_content", "ui"],
      defaultEnabled: false,
      uses: {
        services: SERVICES,
        secrets: [TOKEN_SLOT],
        // The token's hosts, then the CI log hosts, which never get the token (github-loop §3.1).
        hosts: [...env.allowedHosts, ...LOG_HOSTS],
        emits: [GITHUB_EVENT, "github.pull.closed", "evals.subject.ready"],
      },
      settings: {
        fields: [
          {
            key: TOKEN_SLOT,
            kind: "secret",
            label: "Bot account token",
            help: `The bot account's fine-grained token. Easier on the GitHub screen (/settings/github), which checks it first. Make one on GitHub's token page: ${TOKEN_PAGE_URL}`,
            required: true,
            credentialType: "bearer",
          },
          {
            key: "paused",
            kind: "toggle",
            label: "Pause every repository",
            help: "While on, no GitHub trigger fires and no review or fix starts, custom automations included.",
            default: false,
          },
        ],
      },
    },
    bundle,
    facts: GITHUB_FACTS,
    load(host) {
      env = githubEnv(host.env, { ...(o.apiBase ? { apiBase: o.apiBase } : {}), ...(o.gitBase ? { gitBase: o.gitBase } : {}) });
      markKey = markKeyOf(o.markKey ?? host.env[MARK_KEY_ENV]);
      host.services.provide(GitHubControl, createControl(scopes, deps));
      host.services.provide(GitHubLookup, createLookup(scopes));
      const work = createWork(scopes);
      host.services.provide(GitHubWork, work);
      host.services.provide(evalSourceKey("github"), createGithubEvalSource(work));
      host.services.provide(ScorecardEvidenceSource, {
        read: (space, candidates, options) => readScorecard(scopes.get(space.id), candidates, options),
      });
    },
    async enable(ctx) {
      const s: Scope = { space: ctx.space, ctx, deps, rate: { current: null } };
      scopes.set(ctx.space.id, s);
      ctx.onDispose(() => {
        if (scopes.get(ctx.space.id) === s) scopes.delete(ctx.space.id);
      });
      const tools: ToolDef[] = buildTools(scopeOf);
      for (const t of tools) ctx.register.tool(t);
      for (const n of buildNodes(scopeOf, new Map(tools.map((t) => [t.name, t])))) ctx.register.node(n);
      await recover(s).catch((err: unknown) =>
        ctx.log.warn({ err }, "github: could not recover reviews"),
      );
    },
    health,
  });
}

export const githubPlugin = createGithubPlugin();
export { KEYS };
