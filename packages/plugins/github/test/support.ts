// Shared setup. Database rules as in `@polvo/db`'s own tests: only `TEST_DATABASE_URL` is read,
// the `polvo` database is refused, and every space made here is dropped afterwards. GitHub is the
// local fake (`src/testing`); runs, approvals, budget and workspaces are the kernel's fakes.
import { randomBytes, randomUUID } from "node:crypto";

import {
  closePool,
  createPool,
  destroySpace,
  migrateLandlord,
  provisionSpace,
  user,
  withLandlordDb,
} from "@polvo/db";
import { insertGhRun } from "@polvo/db/github";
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

import { githubEnv } from "../src/env.js";
import { markKeyOf, runMark } from "../src/mark.js";
import type { Scope } from "../src/scope.js";
import { spaceStore } from "../src/store.js";
import { startFakeGithub, type FakeGithub } from "../src/testing/index.js";
import { skipOrFail } from "../../../../vitest.shared.js";

export const BASE_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;
export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_api). GitHub database tests skipped.";

/** True when TEST_DATABASE_URL is set. With `POLVO_REQUIRE_TEST_DB=1`, throws instead of `false`;
 * an unreachable database then fails in `openTestDb`. */
export function databaseAvailable(): boolean {
  if (!BASE_URL) return skipOrFail(SKIP_MESSAGE);
  if (new URL(BASE_URL).pathname.slice(1) === "polvo")
    throw new Error('TEST_DATABASE_URL points at "polvo", which tests must never use');
  return true;
}

export interface TestDb {
  space(o?: { timezone?: string }): Promise<SpaceRef>;
  cleanup(): Promise<void>;
}

export async function openTestDb(): Promise<TestDb> {
  if (!BASE_URL) throw new Error(SKIP_MESSAGE);
  await closePool();
  createPool(BASE_URL, { max: 8 });
  await migrateLandlord();
  const spaceIds: string[] = [];
  return {
    async space(o = {}) {
      const userId = `test_${randomUUID()}`;
      await withLandlordDb((db) =>
        db.insert(user).values({ id: userId, name: "Test", email: `${userId}@test.invalid` }),
      );
      const row = await provisionSpace({
        name: "GitHub test",
        slug: `gh-${randomBytes(5).toString("hex")}`,
        ownerUserId: userId,
        timezone: o.timezone ?? "UTC",
      });
      spaceIds.push(row.id);
      return { id: row.id, schemaName: row.schemaName, slug: row.slug, timezone: row.timezone };
    },
    async cleanup() {
      for (const id of spaceIds) await destroySpace(id).catch(() => undefined);
      await closePool();
    },
  };
}

export const BOT = { id: 4242, login: "polvo-bot", avatar_url: "https://avatars.example/4242" };
export const TOKEN = `github_pat_${"t".repeat(40)}`;
export const REPO = "acme/app";
export const sha = (c: string) => c.repeat(40).slice(0, 40);
/** The install's loop-guard mark key in these tests (the host derives the real one). */
export const MARK_KEY = "ab".repeat(32);

/** A commit message with a valid polvo trailer for `ledgerId` on `parentSha`, as a fix commit has. */
export function markedMessage(space: SpaceRef, o: { ledgerId: string; parentSha: string; repo?: string }): string {
  const key = markKeyOf(MARK_KEY)(space.id)!;
  const mark = runMark(key, { repo: o.repo ?? REPO, ledgerId: o.ledgerId, parentSha: o.parentSha });
  return `polvo: fix findings in #1\n\nPolvo-Run: ${o.ledgerId} ${mark}`;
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
  close(): Promise<void>;
}

/** A space with the plugin's scope over fakes, and a fake GitHub holding the bot's token. */
export async function world(db: TestDb, o: { token?: string | null } = {}): Promise<World> {
  const space = await db.space();
  const gh = await startFakeGithub();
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
    deps: { store: spaceStore, now: () => clock.now, env: () => env, markKey: markKeyOf(MARK_KEY) },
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
    close: () => gh.close(),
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
  await w.scope.deps.store.run(w.space, (d) =>
    insertGhRun(d, {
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
    }),
  );
}
