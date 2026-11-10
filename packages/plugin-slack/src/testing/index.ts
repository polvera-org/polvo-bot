// @polvo/plugin-slack/testing: a fake Slack (Web API and Socket Mode) and a plugin pointed at it.
import { createSlackPlugin, type SlackPluginOptions } from "../plugin.js";
import type { FakeSlack } from "./fake-slack.js";

export {
  createFakeSlack,
  type FakeEnvelope,
  type FakeMessage,
  type FakePost,
  type FakeSlack,
  type FakeSlackApp,
} from "./fake-slack.js";

/**
 * The Slack plugin talking to a fake: fast reconnects, no pause between posts, no API retries.
 * Give each space the tokens of its own `fake.addApp()`.
 */
export function createSlackPluginForFake(fake: FakeSlack, over: SlackPluginOptions = {}) {
  return createSlackPlugin({
    apiBase: fake.apiBase,
    ...over,
    timing: {
      backoffMs: 20,
      maxBackoffMs: 200,
      helloTimeoutMs: 2_000,
      postGapMs: 0,
      apiRetries: 0,
      ...over.timing,
    },
  });
}
