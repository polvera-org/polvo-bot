// What the owner does in Slack, as data: the settings screen renders it, the README repeats it.
// Nothing here has been tried against a real Slack workspace (see the README).
import { TRUSTED_SENDERS_KEY, type SettingsField } from "@polvo/kernel";

/** The settings field of the channel's sender allowlist (agent's computer design 19). */
export const SLACK_TRUSTED_SENDERS_FIELD: SettingsField = {
  key: TRUSTED_SENDERS_KEY,
  kind: "text",
  label: "Who gets the agent's computer",
  help: "Optional. Slack member IDs, separated by commas. A message from someone listed here runs with the agent's computer: a shell with open internet, git push and gh with your GitHub token. Leave it empty and no Slack message does. polvo checks the member ID Slack sends with the message, never a name. Only the space's owner can change this list.",
};

/** Bot token scopes, each with why polvo needs it. */
export const SLACK_BOT_SCOPES = [
  { scope: "app_mentions:read", why: "See messages that mention the bot in a channel." },
  { scope: "channels:history", why: "Read your messages in public channels the bot was added to." },
  { scope: "groups:history", why: "The same in private channels the bot was added to." },
  { scope: "im:history", why: "Read the direct messages you send the bot." },
  { scope: "im:read", why: "Know which conversations are direct messages." },
  { scope: "im:write", why: "Open a direct message with you, for the test message." },
  { scope: "chat:write", why: "Post replies, and messages you approved." },
  { scope: "reactions:write", why: "Put 👀 on your message while an agent works on it." },
] as const;

/** Bot events to subscribe to. */
export const SLACK_BOT_EVENTS = [
  { event: "message.im", why: "Direct messages to the bot." },
  { event: "app_mention", why: "Messages that mention the bot." },
  { event: "message.channels", why: "Messages in public channels you asked polvo to watch." },
  { event: "message.groups", why: "The same for private channels." },
] as const;

/** The app-level token's scope (Socket Mode). */
export const SLACK_APP_TOKEN_SCOPE = "connections:write";

/**
 * A Slack app manifest for "Create New App → From a manifest". JSON, which Slack accepts as well
 * as YAML. It turns on Socket Mode, so polvo needs no public URL.
 */
export function slackAppManifest(name = "polvo"): Record<string, unknown> {
  return {
    display_information: {
      name,
      description: "Talk to your polvo agents from Slack.",
    },
    features: {
      app_home: {
        home_tab_enabled: false,
        messages_tab_enabled: true,
        messages_tab_read_only_enabled: false,
      },
      bot_user: { display_name: name, always_online: true },
    },
    oauth_config: { scopes: { bot: SLACK_BOT_SCOPES.map((s) => s.scope) } },
    settings: {
      event_subscriptions: { bot_events: SLACK_BOT_EVENTS.map((e) => e.event) },
      interactivity: { is_enabled: false },
      org_deploy_enabled: false,
      socket_mode_enabled: true,
      token_rotation_enabled: false,
    },
  };
}

export interface SetupStep {
  title: string;
  body: string;
  /** Text to copy, shown in a code box (the manifest). */
  copy?: string;
}

export interface SetupGuide {
  title: string;
  intro: string;
  steps: SetupStep[];
  scopes: readonly { scope: string; why: string }[];
  events: readonly { event: string; why: string }[];
  manifest: Record<string, unknown>;
}

/** The guide the Slack settings screen shows above the fields. */
export const slackSetupGuide: SetupGuide = {
  title: "Connect a Slack app",
  intro:
    "Each space has its own Slack app, so two companies never share a bot. It takes about five minutes, and you need to be allowed to add apps to your Slack workspace.",
  steps: [
    {
      title: "Create the app from our manifest",
      body: 'Open api.slack.com/apps, choose "Create New App", then "From a manifest". Pick your workspace, choose the JSON tab, paste the text below and create the app. It already has the right permissions, events and Socket Mode switched on.',
      copy: JSON.stringify(slackAppManifest(), null, 2),
    },
    {
      title: "Install it to your workspace",
      body: 'In the app\'s "Install App" page, choose "Install to Workspace" and allow it. Then copy the "Bot User OAuth Token" (it starts with xoxb-) into "Bot token" below.',
    },
    {
      title: "Make an app-level token",
      body: `In "Basic Information", under "App-Level Tokens", choose "Generate Token and Scopes". Name it "socket", add the ${SLACK_APP_TOKEN_SCOPE} scope and generate. Copy the token (it starts with xapp-) into "App token" below.`,
    },
    {
      title: "Tell polvo who you are",
      body: 'In Slack, open your own profile, choose the three dots, then "Copy member ID". Paste it into "Your Slack member ID". polvo only listens to that person; everyone else is ignored.',
    },
    {
      title: "Switch it on and say hello",
      body: 'Switch Slack on, then press "Send me a test message". The bot writes to you in Slack. Reply there, and the agent that answers direct messages takes it from there.',
    },
    {
      title: "Channels (optional)",
      body: 'To use the bot in a channel, invite it there with /invite @polvo. In a channel it only reads messages that mention it, unless you list the channel under "Channels to watch", which lets a Slack message start an automation.',
    },
  ],
  scopes: SLACK_BOT_SCOPES,
  events: SLACK_BOT_EVENTS,
  manifest: slackAppManifest(),
};
