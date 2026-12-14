// The GitHub plugin's reviewer, live: the real plugin against the fake GitHub, driven by the web
// app's own clients. The plugin installs no automation and so adds no agent to the team any more
// (#623); the review tool still asks for Vero (`core/wren`) from the core catalog, and an owner who
// deleted Vero is told so rather than given it back (#100).
import { getSpace } from "@polvo/db";
import { BundledAgents } from "@polvo/kernel";
import { startFakeGithub, type FakeGithub } from "@polvo/plugin-github/testing";
import { GITHUB_AGENT_SOURCE, GITHUB_BUNDLE_KEYS, agentSchema, marketInstallResult } from "@polvo/shared";
import type { GithubConnectInput, PluginPatchInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { spaceRefOf } from "../../src/spaces.js";
import { SKIP_MESSAGE, dbReachable } from "../e2e/support/stack.js";
import { startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface GithubClient {
  connectGithub(body: GithubConnectInput): Promise<unknown>;
}
interface PluginsClient {
  updatePlugin(id: string, body: PluginPatchInput): Promise<unknown>;
}
interface AgentsClient {
  listAgents(): Promise<unknown[]>;
  deleteAgent(id: string): Promise<void>;
}
interface MarketClient {
  installMarketEntry(id: string): Promise<unknown>;
}

const TOKEN = `github_pat_${"a".repeat(40)}`;
const APP = "acme/app";

/** A composed server with the GitHub plugin on and connected, and the web clients a test needs. */
async function start() {
  const gh: FakeGithub = await startFakeGithub();
  gh.state.tokens[TOKEN] = { user: { id: 1234567, login: "polvo-bot" } };
  gh.repo(APP);
  const m: Manage = await startManage({ mode: "fake", env: { POLVO_GITHUB_API_BASE: gh.url, POLVO_GITHUB_GIT_BASE: `${gh.url}/git` } });
  const github = await m.web<GithubClient>("api/github.ts");
  const agents = await m.web<AgentsClient>("api/agents.ts");
  const market = await m.web<MarketClient>("api/market.ts");
  await (await m.web<PluginsClient>("api/plugins.ts")).updatePlugin("github", { enabled: true });
  await github.connectGithub({ token: TOKEN });
  return {
    m,
    agents,
    listAgents: async () => z.array(agentSchema).parse(await agents.listAgents()),
    add: async (key: string) => marketInstallResult.parse(await market.installMarketEntry(key)).id,
    async stop() {
      await m.stop();
      await gh.close();
    },
  };
}

describe.skipIf(!reachable)("the review tool's reviewer the owner deleted", () => {
  let w: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    w = await start();
  });
  afterAll(async () => {
    await w?.stop();
  });

  it("connecting GitHub adds no agent", async () => {
    expect(await w.listAgents()).toEqual([]);
  });

  it("is not added back: asking for it says so", async () => {
    await w.agents.deleteAgent(await w.add(GITHUB_BUNDLE_KEYS.reviewer));
    const space = spaceRefOf((await getSpace(w.m.spaceId))!);
    const ensure = w.m.composed.kernel.services.get(BundledAgents).ensure(space, { pluginId: GITHUB_AGENT_SOURCE, key: GITHUB_BUNDLE_KEYS.reviewer });
    await expect(ensure).rejects.toThrow(/^Vero was deleted from this space\. Add it again from the Market/);
    expect(await w.listAgents()).toEqual([]);
  });
});
