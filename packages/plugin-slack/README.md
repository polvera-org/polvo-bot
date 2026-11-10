# @polvo/plugin-slack

Slack for polvo: the owner talks to an agent from Slack, a Slack message can start an automation, and an automation can post to Slack after the owner approves the exact text. Imports `@polvo/kernel`, `zod` and node builtins only. No Slack SDK: `fetch` for the Web API, Node 22's global `WebSocket` for Socket Mode (ported from `cib:packages/slack/src/hub.ts`).

```ts
import { slackPlugin } from "@polvo/plugin-slack";
await kernel.load([slackPlugin, ...]);
```

**Nothing here has been run against real Slack.** There is no Slack workspace on this machine and no tokens were asked for. Everything is tested against the fake in `@polvo/plugin-slack/testing`, which follows Slack's documented Web API and Socket Mode shapes. See [Not verified](#not-verified).

## What it contributes

| Kind    | Id              | What it does                                                                                                                                                                         |
| ------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Channel | `slack`         | Inbound messages to `Intake`; `send` and `update` for replies. `capabilities: { threads: true, edit: true, maxTextLen: 12000 }`                                                      |
| Tool    | `slack_post`    | Posts in a channel. `effect: "outward"`: always needs approval (G-3, SLK-8). Idempotent by key                                                                                       |
| Trigger | `slack.message` | "A Slack message". Config `{ place?, contains? }`, payload the `InboundMessage`. From the kernel's `channelMessageTrigger`; a message it fires on does not also start a chat (SLK-7) |
| Action  | `slack.send`    | "Send to Slack". `nodeFromTool(slack_post)`: config `{ place, text, thread? }`, output `{ externalId }`; waits on its own approval                                                   |

Off by default (`defaultEnabled: false`). One Slack app per space (SLK-9): tokens, the connection and all state are per space.

## What the host must provide and call

Nothing beyond the normal plugin lifecycle. The composition root:

1. Loads it: `kernel.load([slackPlugin, ...])`, or `createSlackPlugin(options)` for a durable sent-log or the fake.
2. Provides the engine's service keys before load: the plugin uses **`Intake`** (required for inbound), **`Redact`** (optional, applied to every outgoing text) and **`Audit`** (optional, for ignored senders). `Tools` and `Approvals` are used through `nodeFromTool`.
3. Opens spaces as usual. `kernel.enable`/`openSpace` starts the space's connection (in the background; `enable` never waits for Slack). `kernel.disable`, `closeSpace`, `reconfigure` and `dispose` close it. There is no other start or stop call.
4. Stores the two secret fields as credentials (`credentials.plugin_id = "slack"`, `slot = "botToken"` and `"appToken"`), exposed through `ctx.secrets`. The plugin reads a token only inside `secrets.use` for the length of one HTTP request; it holds no token in memory.
5. Optionally passes `POLVO_SLACK_API_BASE` in `HostContext.env` to point the Web API somewhere else (development: the fake).

The engine's Intake then does the rest, as designed (architecture 3.3): the owner gate again, durable dedup (`claimInbound`), the rate limit, commands (`stop`, `status`, `new`, `clear`), binding the conversation key to the agent's thread, and posting the run's final summary back through `channel.send` with the same `conversationKey`.

### Options

```ts
createSlackPlugin({
  apiBase?: string,                 // default POLVO_SLACK_API_BASE, else https://slack.com/api
  fetch?: FetchLike,
  socket?: (url) => SocketLike,     // default: new WebSocket(url)
  sentLog?: (space) => SentLog,     // default: in memory, per space (lost on restart)
  timing?: { backoffMs, maxBackoffMs, helloTimeoutMs, postGapMs, apiRetries },
});
```

## Settings

| Key            | Kind             | Notes                                                                                                     |
| -------------- | ---------------- | --------------------------------------------------------------------------------------------------------- |
| `botToken`     | secret (`token`) | `xoxb-…`, from "OAuth & Permissions"                                                                      |
| `appToken`     | secret (`token`) | `xapp-…`, from "Basic Information" › "App-Level Tokens", scope `connections:write`                        |
| `ownerUserId`  | text, required   | The owner's member id (`U…`). The only person polvo listens to                                            |
| `defaultAgent` | select (agents)  | Who answers in Slack. **Not honoured yet**: see [Kernel gaps](#kernel-gaps)                               |
| `places`       | text             | Channel IDs, comma separated, where every owner message is read (so a trigger can fire without a mention) |

A space without these filled is normal: nothing connects and `health` says what is missing.

**Actions.** `test` ("Test connection"): `auth.test` with the bot token, then `apps.connections.open` with the app token (the one-use URL is discarded). `testMessage` ("Send me a test message"): opens a DM with the owner and posts a hello.

**Health**, in the words the settings screen shows:

| State                        | Status      | Message                                                                                                                                     |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings missing             | unavailable | "Not set up yet. Add the bot token, the app token and your Slack member ID; the guide shows where to find each one." (only what is missing) |
| Connected                    | ok          | "Connected as @polvo in Acme."                                                                                                              |
| Connected, last reply failed | degraded    | "Connected as @polvo in Acme. The last reply could not be posted (Slack said not_in_channel). Invite the bot to that channel with /invite." |
| First connect                | degraded    | "Connecting…"                                                                                                                               |
| Dropped, retrying            | degraded    | "Reconnecting…" (`detail`: attempt, reason, retryAt)                                                                                        |
| App token refused            | unavailable | "Slack refused the app token: create one with `connections:write` under …"                                                                  |
| Bot token refused            | unavailable | "Slack refused the bot token: copy the "Bot User OAuth Token" … again …"                                                                    |
| Socket Mode off              | unavailable | "Socket Mode is off in your Slack app. …"                                                                                                   |
| Plugin off, tokens fine      | ok          | "Ready. Switch Slack on to connect as @polvo in Acme."                                                                                      |

`detail.ignoredMessages` counts messages addressed to the bot by anyone but the owner.

## Setup guide (what the owner does in Slack)

`slackSetupGuide` (exported) is this guide as data: `{ title, intro, steps: [{ title, body, copy? }], scopes, events, manifest }`. `slackAppManifest()` is the app manifest as JSON. The kernel's settings schema has no place for a guide (see gaps), so the web app must import or be served it.

1. **Create the app from the manifest.** api.slack.com/apps › "Create New App" › "From a manifest" › pick the workspace › JSON tab › paste `slackAppManifest()` › create. It sets the scopes, the events, the bot user, the Messages tab and Socket Mode.
2. **Install it** ("Install App" › "Install to Workspace"). Copy the **Bot User OAuth Token** (`xoxb-`) into "Bot token".
3. **Make an app-level token**: "Basic Information" › "App-Level Tokens" › "Generate Token and Scopes", scope `connections:write`. Copy it (`xapp-`) into "App token".
4. **Member ID**: in Slack, your profile › ⋯ › "Copy member ID" (`U01ABCDE23`) into "Your Slack member ID".
5. **Switch Slack on** and press "Send me a test message". Reply in Slack.
6. **Channels (optional)**: `/invite @polvo` in the channel. There the bot reads only mentions and threads it is in, unless the channel's ID is under "Channels to watch".

Bot scopes: `app_mentions:read`, `channels:history`, `groups:history`, `im:history`, `im:read`, `im:write`, `chat:write`, `reactions:write`. Bot events: `message.im`, `app_mention`, `message.channels`, `message.groups`. App-level token scope: `connections:write`. No request URL, no interactivity, no slash commands.

## Behaviour

**Inbound.** Read: DMs to the bot; in channels, messages that mention it, replies in a thread polvo is in (it saw or posted there since start), and every message in a watched channel. Only from `ownerUserId`; anyone else addressing the bot is ignored, counted and audited (`channel.rejected`, sender and place, never the text) and never answered; other people's chatter in a watched channel is ignored silently. Ignored too: edits, deletions, joins, any bot's posts, the bot's own. Mentions of the bot are stripped; Slack's `<url|label>`, `<@U…>`, `<#C…|name>` and entities become plain text.

- `externalId` = `<channel>:<ts>` (dedup key). `conversationKey` = `<channel>:<thread_ts ?? ts>`: a Slack thread is one conversation; a new top-level DM is a new conversation key (the engine routes both to the agent's one thread).
- Dedup in the plugin (the last 2,000 ids, in memory) catches Slack redeliveries and the double `message` + `app_mention` event of one message. The engine's `claimInbound` is the durable one.
- **Attachments are not supported.** A message with files passes its text plus a note that files were attached and polvo cannot open them.
- **Progress signal**: 👀 (`eyes`) on the owner's message when it is handed to Intake, removed when the first reply is posted in that conversation. No streaming into Slack. A message claimed by a trigger keeps its 👀 (the plugin cannot tell it was claimed).

**Outbound.** `channel.send` converts markdown to mrkdwn (bold, italic, strike, headings, links, images as links, bullets; code kept; `<`, `>`, `&` escaped so text cannot ping `@channel`), splits text over 3,900 characters at paragraph, line or word breaks (a code block cut in two is closed and reopened), posts the pieces in order in the thread, paced at one post a second per space, and returns the first piece's id. `update` edits one message (first piece only). A failed post is logged with Slack's error code, shown in health, and rethrown (the engine logs it).

**`slack_post`.** Input `{ place, text, thread? }`: `place` a channel ID or `#name`, `thread` a conversation key or a ts. `confirm` binds `{ place, text (redacted), threadTs? }` and shows "Post to #launch on Slack" with the text; it is blocked when there is no bot token. `execute` posts the binding, not the input, and first looks up `ctx.idempotencyKey` in the sent-log: the same key posts once.

**Connection.** `apps.connections.open` with the app token, then the WebSocket. Every envelope is acknowledged before anything else. `hello` means connected. On a drop: retry with backoff (1 s doubling to 30 s). On `disconnect` (`warning`, `refresh_requested`): reconnect at once. On `link_disabled` or a refused token (`invalid_auth`, `not_allowed_token_type`, `token_revoked`, ...): stop and wait for a settings save, one attempt only. No `hello` in 30 s: drop and retry.

## Limits

- One message per second per space when posting; Slack's per-channel limit is about the same. 429s are retried with `Retry-After`.
- `maxTextLen` 12,000 characters (the engine clips longer replies before `send`); `slack_post` text at most 12,000.
- Channel places are IDs. Names are not looked up (that needs `channels:read`); `slack_post` passes `#name` to Slack, which accepts names for `chat.postMessage`.
- Known threads and dedup ids live in memory: after a restart, a channel thread needs a mention again (DMs are unaffected).

## Testing

```sh
pnpm --filter @polvo/plugin-slack test
```

No network: the fake listens on 127.0.0.1, port 0. `@polvo/plugin-slack/testing` exports:

- `createFakeSlack()`: the Web API methods the plugin calls (`auth.test`, `apps.connections.open`, `chat.postMessage`, `chat.update`, `reactions.add/remove`, `conversations.open`) and the Socket Mode WebSocket (a minimal RFC 6455 server, no dependency). `addApp()` gives an app with its own tokens and bot; `message(appId, { user, text, channel?, thread_ts?, ... })` delivers an event and returns `{ envelopeId, ts }`; `posts`, `updates`, `reactions`, `acks`, `calls` (no tokens) record what happened; `drop`, `disconnect(reason)`, `revoke(app, "bot" | "app")`, `failNext(method, error)` break things; `waitFor(fn)` polls.
- `createSlackPluginForFake(fake, options?)`: the plugin pointed at it, with fast reconnects and no pacing.

For `assemble`'s end-to-end tests:

```ts
const fake = await createFakeSlack();
const app = fake.addApp();
// load createSlackPluginForFake(fake); store app.botToken / app.appToken as the space's
// slack credentials and { ownerUserId: "U0OWNER" } as its config; enable slack
await fake.waitFor(() => fake.connections(app.id) === 1);
await fake.message(app.id, { user: "U0OWNER", text: "hello" }); // reaches Intake
await fake.waitFor(() => fake.posts.length > 0); // the agent's reply
```

For development mode, start `createFakeSlack()` in the API process and pass its `apiBase` as `POLVO_SLACK_API_BASE`.

What the tests cover: connect, ack, reconnect after a drop and after a disconnect hint, backoff when Slack is down, a refused app or bot token (one attempt, health names the fix), Socket Mode off; dedup; owner check, counting and audit; bots and edits ignored; thread mapping across messages; mention-only and watched channels; the trigger firing with no chat started; reply in thread as mrkdwn with 👀 removed; long text split; edit; failed post as health; `slack_post` approval, binding and idempotency by key; `slack.send` waiting, approved and denied; secrets in no log, state, health, action result or error; disable and shutdown close the connection; two spaces with two apps isolated. The kernel's plugin, channel, tool and node conformance suites run against it.

## Not verified

Everything against real Slack: the manifest import, the scopes being enough, event shapes beyond the documented ones (for example `file_share`, `thread_broadcast`, Slack Connect), Node's WebSocket against Slack's TLS endpoint, Slack's rate limits, real `disconnect` timing, and how mrkdwn renders on a phone. The first live run should press "Test connection", then "Send me a test message", then DM the bot, mention it in a channel, and run an automation with "Send to Slack".

## Kernel gaps

Stubbed or left out here rather than changing the kernel:

1. **No agent choice on inbound.** `InboundMessage` has no agent field, and the engine's Intake answers with the space's default agent. The `defaultAgent` setting is saved but not used until Intake reads it (for example an optional `agentId` on `InboundMessage`, or Intake reading the slack plugin's config).
2. **No plugin storage.** `slack_post`'s sent-log is an interface (`SentLog`) with an in-memory default; a durable one needs a table or a kernel key-value service, passed through `createSlackPlugin({ sentLog })`.
3. **No way to write a run note from a channel.** A failed reply shows in plugin health and the engine's log, not in the run's transcript: `Channel.send` gets no run id, and Intake's `reply` swallows the error.
4. **No setup guide in `SettingsSchema`.** The guide and manifest are exported as data (`slackSetupGuide`); the settings form needs a field kind or a manifest slot to render it.
5. **No signal that a trigger claimed a message**, so 👀 stays on such a message. Run start and end events carry no channel origin, so the plugin cannot show "working" and "done" per run either; it removes 👀 on the first reply instead.
