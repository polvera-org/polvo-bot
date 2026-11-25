// The Slack calls of one space: tokens lent by the kernel's secrets for each request, posting
// paced (Slack allows about one message per second per channel), long text split, markdown
// converted.
import { sleep } from "@polvo/base";
import type { PluginSecrets, SecretValue } from "@polvo/kernel";

import type { SlackApi, SlackBody, SlackParams, TokenSource } from "./api.js";
import { splitText, toMrkdwn } from "./markdown.js";

export const BOT_TOKEN = "botToken";
export const APP_TOKEN = "appToken";

export interface Identity {
  userId: string;
  botId: string | null;
  /** The bot's name, `polvo`. */
  name: string;
  team: string;
  teamId: string | null;
}

export interface SpaceSlack {
  call(method: string, params: SlackParams, token?: "bot" | "app"): Promise<SlackBody>;
  /** Converts markdown, splits, posts each piece in order. Returns the first piece. */
  post(
    placeId: string,
    markdown: string,
    threadTs?: string,
  ): Promise<{ channel: string; ts: string }>;
  identity(): Promise<Identity>;
}

const asString = (v: unknown, fallback: string): string => (typeof v === "string" ? v : fallback);

const secretText = (s: SecretValue): string =>
  "value" in s ? s.value : "password" in s ? s.password : "";

export function tokenFrom(secrets: PluginSecrets, slot: string): TokenSource {
  return (fn) => secrets.use(slot, (s) => fn(secretText(s)));
}

export function createSpaceSlack(o: {
  api: SlackApi;
  secrets: PluginSecrets;
  /** Minimum time between two posts. */
  postGapMs: number;
}): SpaceSlack {
  const bot = tokenFrom(o.secrets, BOT_TOKEN);
  const app = tokenFrom(o.secrets, APP_TOKEN);
  const call = (method: string, params: SlackParams, token: "bot" | "app" = "bot") =>
    o.api.call(method, params, token === "bot" ? bot : app);

  let tail: Promise<unknown> = Promise.resolve();
  let lastAt = 0;
  const paced = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(async () => {
      const wait = lastAt + o.postGapMs - Date.now();
      if (wait > 0) await sleep(wait);
      lastAt = Date.now();
      return fn();
    });
    tail = run.catch(() => undefined); // ignore: the caller gets the failure from `run`
    return run;
  };

  return {
    call,
    async post(placeId, markdown, threadTs) {
      const pieces = splitText(toMrkdwn(markdown));
      if (pieces.length === 0) pieces.push("(empty)");
      let first: { channel: string; ts: string } | null = null;
      for (const text of pieces) {
        const body = await paced(() =>
          call("chat.postMessage", {
            channel: first?.channel ?? placeId,
            text,
            unfurl_links: false,
            unfurl_media: false,
            ...(threadTs ? { thread_ts: threadTs } : {}),
          }),
        );
        first ??= { channel: asString(body.channel, placeId), ts: asString(body.ts, "") };
      }
      return first!;
    },
    async identity() {
      const r = await call("auth.test", {});
      return {
        userId: asString(r.user_id, ""),
        botId: typeof r.bot_id === "string" ? r.bot_id : null,
        name: asString(r.user, "polvo"),
        team: asString(r.team, "your workspace"),
        teamId: typeof r.team_id === "string" ? r.team_id : null,
      };
    },
  };
}
