import { createTestHost, type TestHost } from "@polvo/kernel/testing";

import {
  createFakeSlack,
  createSlackPluginForFake,
  type FakeSlack,
  type FakeSlackApp,
} from "../src/testing/index.js";

export const OWNER = "U0OWNER";

export interface Env {
  fake: FakeSlack;
  app: FakeSlackApp;
  host: TestHost;
  /** The owner's DM channel with the bot in the fake. */
  dm: string;
  close(): Promise<void>;
}

/** The plugin on, in one space, connected to a fake Slack app. */
export async function connected(
  o: { config?: Record<string, unknown>; secrets?: boolean; connect?: boolean } = {},
): Promise<Env> {
  const fake = await createFakeSlack();
  const app = fake.addApp();
  const host = await createTestHost({
    plugins: [createSlackPluginForFake(fake)],
    config: { slack: { ownerUserId: OWNER, ...o.config } },
    secrets:
      o.secrets === false ? {} : { slack: { botToken: app.botToken, appToken: app.appToken } },
  });
  if (o.connect !== false && o.secrets !== false)
    await fake.waitFor(() => fake.connections(app.id) === 1);
  return {
    fake,
    app,
    host,
    dm: `D${OWNER.slice(1)}`,
    async close() {
      await host.dispose();
      await fake.close();
    },
  };
}

export const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));
