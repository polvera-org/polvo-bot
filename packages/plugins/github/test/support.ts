// Shared setup. Database rules as in `@polvo/db`'s own tests: only `TEST_DATABASE_URL` is read (or SQLite with
// `POLVO_TEST_DB=sqlite`),
// the `polvo` database is refused, and every space made here is dropped afterwards. GitHub is the
// local fake (`src/testing`); runs, approvals, budget and workspaces are the kernel's fakes.
import { insertGhRun } from "@polvo/db/github";
import { openTestDatabase } from "@polvo/db/testing";
import {
  BundledAgents,
  ManagedWorkspaces,
  Sandbox,
  type Disposable,
  type JobRegistrar,
  type SpaceContext,
  type SpaceRef,
} from "@polvo/kernel";
import {
  createFakeBundledAgents,
  createFakeManagedWorkspaces,
  createFakeSandbox,
  createFakeSecrets,
  createFakeServices,
  createMemoryLogger,
  type FakeBundledAgents,
  type FakeManagedWorkspaces,
  type FakeSandbox,
  type FakeSecrets,
  type FakeServices,
} from "@polvo/kernel/testing";

import { expect } from "vitest";

import { githubEnv } from "../src/env.js";
import { markKeyOf, runMark } from "../src/mark.js";
import { toGithubMarkdown } from "../src/markdown.js";
import type { Scope } from "../src/scope.js";
import { startFakeGithub, type FakeGithub } from "../src/testing/index.js";
import { testDbConfig, testDbConfigured } from "../../../../vitest.shared.js";

export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_api). GitHub database tests skipped.";

/** True on SQLite, or when TEST_DATABASE_URL is set. With `POLVO_REQUIRE_TEST_DB=1`, throws
 * instead of `false`; an unreachable database then fails in `openTestDb`. */
export function databaseAvailable(): boolean {
  return testDbConfigured(SKIP_MESSAGE);
}

export interface TestDb {
  space(o?: { timezone?: string }): Promise<SpaceRef>;
  cleanup(): Promise<void>;
}

export async function openTestDb(): Promise<TestDb> {
  const cfg = testDbConfig(SKIP_MESSAGE);
  if (!cfg) throw new Error(SKIP_MESSAGE);
  const db = await openTestDatabase(cfg, { max: 8 });
  return {
    async space(o = {}) {
      const row = await db.space({ name: "GitHub test", timezone: o.timezone ?? "UTC" });
      return { id: row.id, schemaName: row.schemaName, slug: row.slug, timezone: row.timezone };
    },
    cleanup: () => db.close(),
  };
}

export const BOT = { id: 4242, login: "polvo-bot", avatar_url: "https://avatars.example/4242" };
export const TOKEN = `github_pat_${"t".repeat(40)}`;
export const REPO = "acme/app";
export const sha = (c: string) => c.repeat(40).slice(0, 40);
/** The install's loop-guard mark key in these tests (the host derives the real one). */
export const MARK_KEY = "ab".repeat(32);

/**
 * A commit message with a valid trailer for `ledgerId` on `parentSha`, as a fix commit has. `old`:
 * as a fix commit made before #234 was, with the old title and the `Polvo-Run:` trailer.
 */
export function markedMessage(space: SpaceRef, o: { ledgerId: string; parentSha: string; repo?: string; old?: boolean }): string {
  const key = markKeyOf(MARK_KEY)(space.id)!;
  const mark = runMark(key, { repo: o.repo ?? REPO, ledgerId: o.ledgerId, parentSha: o.parentSha });
  return o.old ? `polvo: fix findings in #1\n\nPolvo-Run: ${o.ledgerId} ${mark}` : `[auto-fix] findings in #1\n\nAuto-Run: ${o.ledgerId} ${mark}`;
}

export interface World {
  space: SpaceRef;
  gh: FakeGithub;
  fakes: FakeServices;
  workspaces: FakeManagedWorkspaces;
  /** Available (users mode) unless a test says otherwise. */
  sandbox: FakeSandbox;
  agents: FakeBundledAgents;
  secrets: FakeSecrets;
  scope: Scope;
  /** The clock the plugin reads. */
  clock: { now: Date };
  config: Record<string, unknown>;
  emitted: { key: string; payload: unknown }[];
  jobs: { key: string; fn: (signal: AbortSignal) => Promise<void> }[];
  /**
   * Words a test gives the plugin as a person's or an agent's (an owner's note, say) that name the
   * product on purpose: the sweep takes them out, raw and as posted (`toGithubMarkdown`), and still
   * reads the plugin's own words around them.
   */
  quoted: string[];
  /** Stops the fake GitHub, then fails when anything the plugin wrote names the product (`productNamed`). */
  close(): Promise<void>;
}

/**
 * What a reader on GitHub sees of a text the plugin wrote: the hidden `<!-- polvo:… -->` markers and
 * branch names under `polvo/` taken out, the only places the product's name may stay (#234).
 */
export const visibleText = (text: string): string => text.replace(/<!-- polvo:[^>]*-->/g, "").replace(/\bpolvo\/[\w./-]+/g, "");

/** Request fields that hold a branch name, which may name the product (`polvo/fix-…`, a repo's own). */
const BRANCH_FIELDS = new Set(["head", "base", "ref"]);

/** Every string value in a request body, however deep (a GraphQL reply's text sits in `variables`). */
function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([k, v]) => (BRANCH_FIELDS.has(k) ? [] : stringsIn(v)));
  return [];
}

/**
 * The sweep (#234): every text the plugin handed GitHub in this world that still names the product
 * once `visibleText` took the markers and branch names out. That is every write to the fake GitHub
 * (comments, reviews, inline comments, thread replies, pull request titles and bodies, labels) and
 * every commit message and fix pull request the plugin gave the publish step (`commitFix`,
 * `publishFix`). A GraphQL query's own text is the plugin's request, not something posted.
 */
export function productNamed(w: Pick<World, "gh" | "workspaces" | "quoted">): string[] {
  const posted = w.gh.state.writes.flatMap((x) => {
    const body = x.body as { query?: unknown; variables?: unknown } | null | undefined;
    return x.path.endsWith("/graphql") ? stringsIn(body?.variables) : stringsIn(body);
  });
  const handed = [
    ...w.workspaces.commits.map((c) => c.message),
    ...w.workspaces.published.flatMap((p) => [p.title, p.body]),
  ];
  const unquote = (t: string) => w.quoted.reduce((acc, q) => acc.split(q).join("").split(toGithubMarkdown(q)).join(""), t);
  return [...posted, ...handed].filter((t) => /polvo/i.test(visibleText(unquote(t))));
}

/** A space with the plugin's scope over fakes, and a fake GitHub holding the bot's token. */
export async function world(db: TestDb, o: { token?: string | null; gitRoot?: string; timezone?: string } = {}): Promise<World> {
  const space = await db.space(o.timezone ? { timezone: o.timezone } : undefined);
  const gh = await startFakeGithub(o.gitRoot ? { gitRoot: o.gitRoot } : {});
  gh.state.tokens[TOKEN] = { user: BOT, expiration: "2027-01-01 00:00:00 UTC" };
  gh.repo(REPO);
  const fakes = createFakeServices();
  const workspaces = createFakeManagedWorkspaces();
  const agents = createFakeBundledAgents();
  fakes.services.provide(ManagedWorkspaces, workspaces);
  fakes.services.provide(BundledAgents, agents);
  const sandbox = createFakeSandbox();
  fakes.services.provide(Sandbox, sandbox);
  const secrets = createFakeSecrets(o.token === null ? {} : { token: o.token ?? TOKEN });
  const clock = { now: new Date("2026-11-10T09:00:00Z") };
  const config: Record<string, unknown> = {};
  const emitted: World["emitted"] = [];
  const jobs: World["jobs"] = [];
  const quoted: string[] = [];
  /** What the plugin keeps in `ctx.data`, by key. */
  const kept = new Map<string, unknown>();
  const env = githubEnv({ POLVO_GITHUB_API_BASE: gh.url, POLVO_GITHUB_GIT_BASE: `${gh.url}/git` });
  const jobRegistrar: JobRegistrar = {
    poller: (): Disposable => ({ dispose: () => undefined }),
    run: (key, fn) => void jobs.push({ key, fn }),
  };
  const ctx = {
    space,
    pluginId: "github",
    config,
    secrets,
    data: {
      get: (key: string) => kept.get(key),
      set: (key: string, value: unknown) => {
        if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key)) return Promise.reject(new Error(`invalid data key ${JSON.stringify(key)}`)); // the kernel's own rule
        if (value === undefined) kept.delete(key);
        else kept.set(key, value);
        return Promise.resolve();
      },
    },
    services: fakes.services,
    events: {
      emit: (key: string, payload: unknown) => void emitted.push({ key, payload }),
      on: () => ({ dispose: () => undefined }),
    },
    register: {},
    jobs: jobRegistrar,
    log: createMemoryLogger(),
    onDispose: () => undefined,
  } as unknown as SpaceContext;
  const scope: Scope = {
    space,
    ctx,
    deps: { now: () => clock.now, env: () => env, markKey: markKeyOf(MARK_KEY) },
    rate: { current: null },
  };
  return {
    space,
    gh,
    fakes,
    workspaces,
    sandbox,
    agents,
    secrets,
    scope,
    clock,
    config,
    emitted,
    jobs,
    quoted,
    close: async () => {
      await gh.close();
      expect(productNamed({ gh, workspaces, quoted }), "what the plugin wrote on GitHub names the product").toEqual([]);
    },
  };
}

/** The Reviewer's final message with one findings block. */
export function findingsMessage(findings: unknown[], summary = "Read it."): string {
  return `I read the change.\n\n\`\`\`polvo-findings\n${JSON.stringify({ version: 1, summary, findings })}\n\`\`\``;
}

export const minor = (o: Record<string, unknown> = {}) => ({
  severity: "minor",
  category: "typo",
  path: "src/a.ts",
  line: 2,
  title: "Typo",
  body: "Spelled wrong, ask @maintainer.",
  fix: "Rename it.",
  ...o,
});
export const human = (o: Record<string, unknown> = {}) => ({
  severity: "needs_human",
  category: "security",
  path: null,
  line: null,
  title: "Token in logs",
  body: "This logs the session token.",
  fix: null,
  ...o,
});

export const PATCH = "@@ -1,1 +1,3 @@\n a\n+b\n+c";

/**
 * Records PR `number` of REPO as opened by Polvo's own flow (review m5): an earlier fix of PR #900
 * whose stacked fix PR it is. Landing needs this, not only the bot account's id.
 */
export async function recordPolvoPr(w: World, number: number): Promise<void> {
  await insertGhRun(w.space, {
      kind: "fix",
      state: "fixed",
      source: "manual",
      harness: "claude",
      fullName: REPO,
      prNumber: 900,
      prTitle: "Earlier work",
      prUrl: `${w.gh.url}/${REPO}/pull/900`,
      headSha: sha("9"),
      fromFork: false,
      fixPrUrl: `${w.gh.url}/${REPO}/pull/${number}`,
      delivered: "stacked",
    });
}
