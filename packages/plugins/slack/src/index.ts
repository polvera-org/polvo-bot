// @polvo/plugin-slack: the Slack channel, the `slack_post` tool and the Slack automation steps.
export {
  createSlackPlugin,
  slackPlugin,
  SLACK_PLUGIN_ID,
  WORKING_REACTION,
  type SlackPluginOptions,
} from "./plugin.js";
export {
  createSlackPostTool,
  slackPostInput,
  slackPostOutput,
  SLACK_POST_MAX,
  type SlackPostDeps,
  type SlackPostInput,
} from "./tool.js";
export {
  createSlackApi,
  isAuthError,
  SlackApiError,
  SlackError,
  type SlackErrorCode,
  SLACK_API_BASE,
  type FetchLike,
  type SlackApi,
  type TokenSource,
} from "./api.js";
export {
  createHub,
  type Hub,
  type HubOptions,
  type HubState,
  type SocketFactory,
  type SocketLike,
} from "./hub.js";
export {
  fromSlackText,
  interpret,
  SLACK_CHANNEL_ID,
  splitKey,
  type Interpretation,
  type SlackMessageEvent,
} from "./inbound.js";
export { escapeSlack, splitText, SLACK_CHUNK, toMrkdwn } from "./markdown.js";
export {
  createMemorySentLog,
  memorySentLogs,
  type SentEntry,
  type SentLog,
  type SentLogFactory,
} from "./sent-log.js";
export {
  slackAppManifest,
  slackSetupGuide,
  SLACK_APP_TOKEN_SCOPE,
  SLACK_BOT_EVENTS,
  SLACK_BOT_SCOPES,
  type SetupGuide,
  type SetupStep,
} from "./setup.js";
export { APP_TOKEN, BOT_TOKEN } from "./client.js";
