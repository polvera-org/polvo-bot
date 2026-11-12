// Shared test setup. Database rules as in `@polvo/db`'s own tests: only `TEST_DATABASE_URL` is
// read, the `polvo` database is refused, and every space made here is dropped afterwards.
// Everything outside is a fake: no network, no spending. Names and domains are invented.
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
import type { SpaceRef, ToolCallContext, ToolDef } from "@polvo/kernel";
import {
  createFakeSecrets,
  createFakeServices,
  createToolContext,
  type FakeServices,
} from "@polvo/kernel/testing";

import { SLOTS, parseConfig, type ResearchConfig } from "../src/config.js";
import {
  createFakeChat,
  createFakeDeepapi,
  createFakeReader,
  createFakeWeb,
  fakeClients,
  newsXml,
  rssXml,
  scriptedResearchModel,
  type FakeChat,
  type FakeDeepapi,
  type FakeReader,
  type FakeWeb,
} from "../src/clients/fake.js";
import type { ChatRequest, ClientFactory } from "../src/clients/types.js";
import type { ChatAnswer } from "../src/clients/fake.js";
import { spaceStore } from "../src/store/db.js";
import { buildContributions } from "../src/tools.js";
import { skipOrFail } from "../../../../vitest.shared.js";

export const BASE_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;
export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_plugin_research). Database tests skipped.";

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
        name: "Research test",
        slug: `rs-${randomBytes(5).toString("hex")}`,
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

// ── Fixture world ───────────────────────────────────────────────────────────

export const FEED_URL = "https://harbortimes.example/feed.xml";
export const ART = {
  harbor: "https://harbortimes.example/2031/03/lantern-editor-2-ships-offline-mode",
  bikes: "https://harbortimes.example/2031/03/city-council-approves-bike-lanes",
  valley: "https://valleypost.example/tech/lantern-editor-2-offline-mode",
  north: "https://northgazette.example/news/2031/lantern-2-editor-offline",
} as const;

export const STORY_TEXT =
  "Lantern 2.0 was released on Monday with an offline mode in 12 languages. The open source editor's maintainers said the release took 9 months.";

export const SETTINGS = {
  topics: "tools: new developer tools, editors and releases",
  rssFeeds: `Harbor Times | ${FEED_URL} | tools`,
  newsSearches: "open source editor release | tools",
  thoroughness: "standard",
} as const;

export const feedXml = rssXml([
  {
    title: "Lantern editor 2.0 ships with offline mode",
    link: ART.harbor,
    description: "The team behind the editor shipped its second major version this week.",
    pubDate: "Mon, 03 Mar 2031 06:00:00 GMT",
  },
  {
    title: "City council approves new bike lanes downtown",
    link: ART.bikes,
    description: "Construction starts in spring.",
    pubDate: "Mon, 03 Mar 2031 05:00:00 GMT",
  },
]);

export const searchXml = newsXml([
  {
    title: "Lantern editor 2.0 ships with offline mode",
    link: ART.valley,
    publisher: "Valley Post",
    publisherUrl: "https://valleypost.example",
    pubDate: "Mon, 03 Mar 2031 07:00:00 GMT",
  },
  {
    title: "Lantern editor 2.0 adds an offline mode",
    link: ART.north,
    publisher: "North Gazette",
    publisherUrl: "https://northgazette.example",
    pubDate: "Mon, 03 Mar 2031 07:30:00 GMT",
  },
]);

export interface Fixture {
  web: FakeWeb;
  reader: FakeReader;
  chat: FakeChat;
  deepapi: FakeDeepapi;
  clients: ClientFactory;
}

/** Feeds, news searches and article pages, a scripted model and DeepAPI. All in memory. */
export function fixture(
  o: {
    web?: (url: string) => string | { status: number; text: string } | undefined;
    /** Wraps the scripted model: answer differently, or fail. */
    model?: (req: ChatRequest, scripted: (req: ChatRequest) => ChatAnswer) => ChatAnswer;
  } = {},
): Fixture {
  const web = createFakeWeb(
    o.web ??
      ((url) => {
        if (url === FEED_URL) return feedXml;
        if (url.startsWith("https://news.google.com/rss/search")) return searchXml;
        return undefined;
      }),
  );
  const reader = createFakeReader({
    [ART.harbor]: { title: "Lantern editor 2.0 ships", text: STORY_TEXT },
    [ART.valley]: {
      title: "Lantern 2.0 offline",
      text: `${STORY_TEXT} Valley Post asked the maintainers for comment.`,
    },
    [ART.north]: {
      title: "Lantern 2.0 editor",
      text: "Lantern 2.0 adds an offline mode. It supports 12 languages.",
    },
  });
  const scripted = scriptedResearchModel();
  const chat = createFakeChat(o.model ? (req) => o.model!(req, scripted) : scripted);
  const deepapi = createFakeDeepapi();
  return { web, reader, chat, deepapi, clients: fakeClients({ web, reader, chat, deepapi }) };
}

/** 10:00 UTC: inside the daily dossier window, whatever the real clock says. */
export const DAYTIME = new Date("2031-03-03T10:00:00.000Z");

export const KEY_VALUE = "sk-test-not-a-real-key-000";

/** Secrets for the plugin: none, or the OpenRouter key (fake value). */
export const secretsWith = (keys: { openrouter?: boolean; deepapi?: boolean } = {}) =>
  createFakeSecrets({
    ...(keys.openrouter ? { [SLOTS.openrouter]: KEY_VALUE } : {}),
    ...(keys.deepapi ? { [SLOTS.deepapi]: KEY_VALUE } : {}),
  });

export interface Bench {
  space: SpaceRef;
  config: ResearchConfig;
  fx: Fixture;
  fakes: FakeServices;
  tools: Map<string, ToolDef>;
  /** Calls a tool's `execute` the way `Tools.invoke` would for an automation step. */
  call(
    name: string,
    input: unknown,
    o?: { key?: string; secrets?: ToolCallContext["secrets"]; run?: ToolCallContext["run"] },
  ): Promise<{ output: Record<string, unknown>; costMicrousd: number }>;
}

export function bench(
  space: SpaceRef,
  o: {
    settings?: Record<string, unknown>;
    fx?: Fixture;
    now?: () => Date;
    openrouter?: boolean;
  } = {},
): Bench {
  const config = parseConfig({ ...SETTINGS, ...o.settings });
  const fx = o.fx ?? fixture();
  const fakes = createFakeServices();
  const { tools } = buildContributions({
    config,
    clients: fx.clients,
    store: spaceStore,
    now: o.now ?? (() => DAYTIME),
  });
  const byName = new Map(tools.map((t) => [t.name, t]));
  const secrets = secretsWith({ openrouter: o.openrouter ?? true });
  return {
    space,
    config,
    fx,
    fakes,
    tools: byName,
    async call(name, input, c = {}) {
      const tool = byName.get(name);
      if (!tool) throw new Error(`no tool ${name}`);
      const { ctx } = createToolContext({
        space,
        services: fakes.services,
        secrets: c.secrets ?? secrets,
        idempotencyKey: c.key ?? `${randomUUID()}:${name}:1`,
        origin: { kind: "automation", automationId: "a1", automationRunId: "r1", nodeId: name },
        ...(c.run ? { run: c.run } : {}),
      });
      const parsed = tool.input.parse(input);
      const r = await tool.execute(parsed, ctx);
      tool.output.parse(r.output);
      return { output: r.output as Record<string, unknown>, costMicrousd: r.costMicrousd ?? 0 };
    },
  };
}

export const STAGE_ORDER = ["enrich", "cluster", "corroborate", "score", "dossier"] as const;

/** Runs the whole pipeline once; returns each stage's output. */
export async function runPipeline(b: Bench, key = `${randomUUID()}:collect:1`) {
  const out: Record<string, Record<string, unknown>> = {};
  const collected = await b.call("research_collect", {}, { key });
  out.collect = collected.output;
  const researchRunId = collected.output.researchRunId as number;
  for (const s of STAGE_ORDER) out[s] = (await b.call(`research_${s}`, { researchRunId })).output;
  return { researchRunId, out };
}
