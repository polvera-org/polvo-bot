// The kernel's conformance suites for the plugin, its tools and its steps, and the plugin inside a
// real kernel: `GitHubControl` provided at load, the trigger armed on the kernel poller with a fake
// clock, catching up after a sleep. The plugin declares no settings button (its token check is
// `GitHubControl.connection`, run below against the fake), so `actions: true` has nothing to press.
import {
  createFakeBundledAgents,
  createFakeJobClock,
  createFakeManagedWorkspaces,
  createTestHost,
  nodeConformance,
  pluginConformance,
  registerConformance,
  toolConformance,
} from "@polvo/kernel/testing";
import { getGhRepo } from "@polvo/db/github";
import { BundledAgents, ManagedWorkspaces, type TriggerContext } from "@polvo/kernel";
import { afterAll, describe, expect, it, vi } from "vitest";

import { GitHubControl } from "../src/control.js";
import { buildNodes } from "../src/nodes.js";
import { createGithubPlugin } from "../src/plugin.js";
import { spaceStore } from "../src/store.js";
import { buildTools } from "../src/tools.js";
import { startFakeGithub } from "../src/testing/index.js";
import { BOT, databaseAvailable, openTestDb, REPO, sha, SKIP_MESSAGE, TOKEN } from "./support.js";

const ID = "77777777-7777-4777-8777-777777777777";

describe("plugin conformance", () => {
  registerConformance(pluginConformance(createGithubPlugin()), it);
  registerConformance(pluginConformance(createGithubPlugin(), { config: { paused: true }, secrets: { token: TOKEN } }), it);
});

// Structure only: running them needs a space's tables (covered by the other test files).
const tools = buildTools(() => null);
const nodes = buildNodes(() => null, new Map(tools.map((t) => [t.name, t])));
const configs: Record<string, unknown> = {
  "github.pull_request": { repo: REPO },
  "github.review": { repo: REPO, prNumber: 1, headSha: sha("a"), agentId: "a1" },
  "github.escalate": { reviewId: ID },
  "github.fix": { reviewId: ID, agentId: "a1" },
  "github.sync": { repo: REPO, prNumber: 1, headSha: sha("a"), baseSha: sha("b"), agentId: "a1" },
  "github.comment": { repo: REPO, prNumber: 1, text: "hi" },
  "github.label": { repo: REPO, prNumber: 1, add: ["bug"] },
  "github.list_prs": { repo: REPO },
};
const inputs: Record<string, unknown> = {
  github_list_prs: { repo: REPO },
  github_comment: { repo: REPO, prNumber: 1, text: "hi" },
  github_label: { repo: REPO, prNumber: 1, add: ["bug"] },
  github_review_pr: { repo: REPO, prNumber: 1 },
};

describe("node conformance", () => {
  for (const n of nodes)
    registerConformance(
      nodeConformance(n, { pluginId: "github", config: configs[n.type], invalidConfig: { repo: "not a repo" }, run: false }),
      it,
    );
});

describe("tool conformance", () => {
  for (const t of tools)
    registerConformance(
      toolConformance(t, { pluginId: "github", input: inputs[t.name], invalidInput: { repo: 5 }, execute: false }),
      it,
    );
});

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

describe.skipIf(!available)("in a kernel", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterAll(async () => {
    for (const c of cleanups.reverse()) await c();
  });

  it("provides GitHubControl, arms the trigger on the kernel poller and catches up after a sleep", async () => {
    const db = await openTestDb();
    cleanups.push(() => db.cleanup());
    const space = await db.space();
    const gh = await startFakeGithub();
    cleanups.push(() => gh.close());
    gh.state.tokens[TOKEN] = { user: BOT };
    for (const n of [1, 2, 3]) gh.pull(REPO, { number: n, sha: sha(String(n)) });

    const clock = createFakeJobClock({ start: Date.parse("2026-11-10T09:00:00Z") });
    const h = await createTestHost({
      plugins: [createGithubPlugin({ now: () => new Date(clock.now()) })],
      space,
      secrets: { github: { token: TOKEN } },
      env: { POLVO_GITHUB_API_BASE: gh.url },
      jobClock: clock,
    });
    cleanups.push(() => h.dispose());
    h.kernel.services.provide(ManagedWorkspaces, createFakeManagedWorkspaces());
    h.kernel.services.provide(BundledAgents, createFakeBundledAgents());
    expect(h.kernel.status(space.id).find((s) => s.pluginId === "github")?.error).toBeUndefined();

    const control = h.kernel.services.get(GitHubControl);
    expect(await control.connection(space, { needs: [] })).toMatchObject({ status: "ok", login: BOT.login });

    const trigger = h.registry.nodeType("github.pull_request")!.value;
    const fired: string[] = [];
    const tctx: TriggerContext<unknown> = {
      space,
      automation: { id: ID, name: "Review new PRs · acme/app" },
      config: trigger.config.parse({ repo: REPO, debounceMinutes: 1, pollSeconds: 60, catchUp: 2 }),
      services: h.kernel.services,
      fire: (e) => {
        fired.push(e.key);
        return Promise.resolve();
      },
    };
    const armed = await trigger.arm!(tctx);
    // A tick talks to Postgres and the fake over real I/O, so the fake clock cannot wait for it.
    // Each step moves the clock just past the next tick, then waits in real time for that tick's
    // last write (the repo's poll row), so no tick is still running when the clock moves again.
    const lastPoll = async () => (await spaceStore.run(space, (d) => getGhRepo(d, REPO)))?.lastPollAt?.getTime() ?? 0;
    const tick = async (ms: number) => {
      const before = await lastPoll();
      await clock.advance(ms);
      await vi.waitFor(async () => expect(await lastPoll()).toBeGreaterThan(before), { timeout: 30_000, interval: 25 });
    };
    await tick(20_000); // first tick (at 9 s): the PRs are new, nothing settled yet
    await vi.waitFor(async () => expect((await spaceStore.run(space, (d) => getGhRepo(d, REPO)))?.lastPollOpenPrs).toBe(3), {
      timeout: 30_000,
      interval: 25,
    });
    expect(fired).toHaveLength(0);
    clock.sleep(30 * 60_000); // the laptop slept
    await tick(70_000);
    expect(fired).toHaveLength(2); // the per-tick limit
    await tick(70_000);
    expect(fired).toHaveLength(3);
    await armed.dispose();
  });
});
