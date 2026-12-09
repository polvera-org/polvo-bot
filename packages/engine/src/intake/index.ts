// Channel intake (architecture 3.3): what happens to a message a channel plugin received. The
// plugin does transport only; the owner gate, dedup, rate limit, commands, routing to a thread and
// the reply are here.
import { clip } from "@polvo/base";
import { PluginFailures, guard, inboundMessageSchema } from "@polvo/kernel";
import type { ChannelIntake, Disposable, InboundMessage, SpaceRef } from "@polvo/kernel";
import {
  bindChannel,
  claimInbound,
  ensureCurrentSegment,
  getActiveRun,
  getAgent,
  getChannelBinding,
  getCurrentSegment,
  getMainAgent,
  getThread,
  getThreadByOriginKey,
  latestChannelBindingOfThread,
  listAgents,
  listSessionMessages,
  listThreadSegments,
  releaseThreadOriginKey,
} from "@polvo/db";
import type { Thread } from "@polvo/db";

import type { EngineAudit } from "../audit/index.js";
import type { EngineDeps, Spaces } from "../core/context.js";
import type { EngineRuns, FinishedRun } from "../runs/index.js";
import { plainReason } from "../sessions/errors.js";
import type { EngineThreads, WorkDecision } from "../threads/service.js";

export interface EngineIntake extends ChannelIntake {
  /** Listeners registered for a space, for tests and the health view. */
  listeners(spaceId: string): number;
}

type Listener = (msg: InboundMessage) => Promise<boolean>;

const COMMANDS = ["stop", "status", "clear"] as const;
type Command = (typeof COMMANDS)[number];

/** The answer to `new` or `/new`, which is no longer a command: another conversation is another chat. */
export const NEW_CHAT_HINT =
  "Use New chat in the app to start another conversation. clear resets this one.";

function words(text: string): string[] {
  return text.trim().toLowerCase().replace(/^\//, "").split(/\s+/);
}

function parseCommand(text: string): { command: Command; decision?: WorkDecision } | null {
  const w = words(text);
  if (w.length > 2 || !COMMANDS.includes(w[0] as Command)) return null;
  const second = w[1];
  if (second !== undefined && second !== "commit" && second !== "discard") return null;
  return { command: w[0] as Command, ...(second ? { decision: second } : {}) };
}

/** `new` or `/new`, alone or with a decision word, as the old command took it. */
function isNewCommand(text: string): boolean {
  const w = words(text);
  return w[0] === "new" && (w.length === 1 || (w.length === 2 && (w[1] === "commit" || w[1] === "discard")));
}

/** A top-level direct message: it belongs to the direct message's own chat, answered top-level. */
const isTopLevelDm = (msg: Pick<InboundMessage, "place" | "isThreadReply">): boolean =>
  msg.place.kind === "dm" && !msg.isThreadReply;

/** The `origin_key` of the chat for a direct message's top level: one per channel and DM place. */
const dmOriginKey = (channelId: string, placeId: string): string => `${channelId}:dm:${placeId}`;

/**
 * Whether a chat's answers go top-level in the direct message rather than into a Slack thread: a
 * direct message's own chat, or a default chat (older bindings made before DM chats existed).
 */
const answersTopLevel = (
  thread: Pick<Thread, "isDefault" | "originKey"> | null | undefined,
  channelId: string,
): boolean => !!thread && (thread.isDefault || !!thread.originKey?.startsWith(`${channelId}:dm:`));

/** The newest message a person wrote in the chat (owner or channel), from its recent segments. */
async function lastPersonMessageKind(
  space: SpaceRef,
  threadId: string,
): Promise<"owner" | "channel" | null> {
  const segments = (await listThreadSegments(space, threadId)).slice(-4).reverse();
  for (const s of segments) {
    const msgs = await listSessionMessages(space, s.id);
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i]!;
      if (m.status === "cancelled") continue;
      if (m.authorKind === "owner" || m.authorKind === "channel") return m.authorKind;
    }
  }
  return null;
}

export function createIntake(d: {
  deps: EngineDeps;
  spaces: Spaces;
  threads: EngineThreads;
  runs: EngineRuns;
  audit: EngineAudit;
}): EngineIntake {
  const { deps, spaces, threads, runs, audit } = d;
  const { redactor, config } = deps;
  const log = deps.log.child({ area: "intake" });
  const listeners = new Map<string, Set<Listener>>();
  const recent = new Map<string, number[]>();
  /** Where to answer a conversation: kept on the binding (`place_id`), cached here. */
  const places = new Map<string, string>();
  const lkey = (spaceId: string, channelId: string) => `${spaceId}:${channelId}`;
  const ckey = (spaceId: string, channelId: string, conversationKey: string) =>
    `${spaceId}:${channelId}:${conversationKey}`;

  /**
   * Answers a conversation. `topLevel`: a new top-level message in the place (a direct message's
   * own chat), not a reply in the Slack thread of `conversationKey`. The place is looked up by
   * the binding of `conversationKey` either way.
   */
  async function reply(
    space: SpaceRef,
    msg: Pick<InboundMessage, "channelId" | "conversationKey">,
    text: string,
    o: { topLevel?: boolean } = {},
  ) {
    const registered = deps
      .registry(space.id)
      .channels()
      .find((c) => c.value.id === msg.channelId);
    const channel = registered?.value;
    const k = ckey(space.id, msg.channelId, msg.conversationKey);
    let placeId = places.get(k);
    if (!placeId) {
      // After a restart the cache is empty; the binding remembers.
      const stored = await getChannelBinding(space, msg.channelId, msg.conversationKey).catch(
        (err: unknown) => {
          log.warn({ err, channelId: msg.channelId }, "could not read a channel binding");
          return null;
        },
      );
      if (stored?.placeId) places.set(k, (placeId = stored.placeId));
    }
    if (!channel || !registered || !placeId) return;
    const failures = deps.services.maybe(PluginFailures);
    try {
      // The channel is plugin code: a slow Slack call must not stall the reply path (H-02).
      await guard(registered.pluginId, "channel.send", () =>
        channel.send({
          ...(o.topLevel ? {} : { conversationKey: msg.conversationKey }),
          placeId,
          text: clip(redactor.redact(text), channel.capabilities.maxTextLen),
        }),
      );
      failures?.ok(space.id, registered.pluginId, "channel.send");
    } catch (err) {
      failures?.report(space.id, registered.pluginId, "channel.send", err);
      log.warn(
        { channelId: msg.channelId, err },
        "channel reply failed",
      );
    }
  }

  function allowed(space: SpaceRef, channelId: string): boolean {
    const k = lkey(space.id, channelId);
    const at = Date.now();
    const window = (recent.get(k) ?? []).filter((t) => at - t < 60_000);
    if (window.length >= config.intakePerMinute) {
      recent.set(k, window);
      return false;
    }
    window.push(at);
    recent.set(k, window);
    return true;
  }

  /**
   * The agent that answers a channel, in this order (each one only while it names an agent with
   * direct chat): the channel plugin's answering agent (`Channel.answeringAgent`, Slack's "Who
   * answers in Slack"), the space's main agent (`getMainAgent`), the first agent with direct chat.
   */
  async function defaultAgent(space: SpaceRef, channelId: string): Promise<string | null> {
    let configured: string | null = null;
    try {
      configured =
        deps
          .registry(space.id)
          .channels()
          .find((c) => c.value.id === channelId)
          ?.value.answeringAgent?.() ?? null;
    } catch (err) {
      log.warn({ channelId, err }, "channel answering agent failed");
    }
    const agents = await listAgents(space, { directChatOnly: true });
    const ok = (id: string | null | undefined) => !!id && agents.some((a) => a.id === id);
    if (ok(configured)) return configured;
    const main = await getMainAgent(space);
    if (main && ok(main.id)) return main.id;
    return agents[0]?.id ?? null;
  }

  /** Binds the conversation key to the segment (an upsert): replies find their place by it. */
  function bind(space: SpaceRef, msg: InboundMessage, sessionId: string) {
    return bindChannel(space, {
      channelId: msg.channelId,
      conversationKey: msg.conversationKey,
      sessionId,
      placeId: msg.place.id,
    });
  }

  /**
   * The chat a conversation talks to (design 2.5), in this order:
   * 1. the `origin_key`: `<channelId>:dm:<placeId>` for a top-level direct message (the direct
   *    message's own chat, titled "<channel name> DM"), else `<channelId>:<conversationKey>` (a
   *    Slack thread, in a channel or under a direct message);
   * 2. the chat with that `origin_key`: that chat, unarchived if it was archived. It keeps its
   *    agent when the answering agent setting changes later. A chat whose agent was deleted is
   *    not used (#102): it gives up the key and stays as it is, archived and readable;
   * 3. otherwise a new chat of the default agent with that `origin_key`.
   */
  async function threadFor(space: SpaceRef, msg: InboundMessage): Promise<string | null> {
    const dm = isTopLevelDm(msg);
    const originKey = dm
      ? dmOriginKey(msg.channelId, msg.place.id)
      : `${msg.channelId}:${msg.conversationKey}`;
    let thread: Thread | null = await getThreadByOriginKey(space, originKey);
    let agentId: string | null = null;
    if (thread?.agentId && (await getAgent(space, thread.agentId))?.deletedAt) {
      // Released only once a live agent can take the conversation over.
      agentId = await defaultAgent(space, msg.channelId);
      if (!agentId) return null;
      await releaseThreadOriginKey(space, thread.id, originKey);
      log.info(
        { threadId: thread.id, channelId: msg.channelId },
        "a channel chat's agent was deleted; the conversation moves to a new chat",
      );
      thread = null;
    }
    if (!thread) {
      agentId ??= await defaultAgent(space, msg.channelId);
      if (!agentId) return null;
      const registered = deps
        .registry(space.id)
        .channels()
        .find((c) => c.value.id === msg.channelId);
      const channelName = registered?.value.name;
      const title = dm
        ? `${channelName || msg.channelId} DM`
        : msg.text.trim().replace(/\s+/g, " ").slice(0, 60);
      try {
        const ref = await threads.create(space, agentId, {
          origin: "channel",
          originKey,
          ...(title ? { title } : {}),
          // The channel keeps this chat: the owner cannot delete it in the app.
          ...(msg.keepChat && registered ? { protectedBy: registered.pluginId } : {}),
        });
        await bind(space, msg, ref.sessionId);
        return ref.threadId;
      } catch (err) {
        // Two first messages of one Slack thread or DM raced (`threads_origin_key_uq`): use the winner's.
        thread = await getThreadByOriginKey(space, originKey);
        if (!thread) throw err;
      }
    }
    if (thread.archivedAt) await threads.unarchive(space, thread.id);
    const threadId = thread.id;
    const segment = await ensureCurrentSegment(space, threadId);
    await bind(space, msg, segment.id);
    return threadId;
  }

  async function receive(space: SpaceRef, raw: InboundMessage): Promise<void> {
    const parsed = inboundMessageSchema.safeParse(raw);
    if (!parsed.success) {
      log.warn(
        { channelId: (raw as { channelId?: unknown } | null)?.channelId },
        "dropped a malformed inbound message",
      );
      return;
    }
    const msg = parsed.data;
    const rt = await spaces.resolve(space);
    // The owner gate (SLK-2): nobody else's message reaches an agent.
    if (!msg.sender.isOwner) {
      await audit.record(space, {
        actor: { kind: "channel", ref: msg.channelId },
        action: "channel.rejected",
        target: msg.externalId,
        detail: { sender: msg.sender.externalId, place: msg.place.id },
      });
      return;
    }
    // Dedup (SLK-5): a transport retry never starts a second run.
    if (!(await claimInbound(space, msg.channelId, msg.externalId))) return;
    if (!allowed(space, msg.channelId)) {
      log.warn({ channelId: msg.channelId }, "inbound rate limit reached; message dropped");
      return;
    }
    places.set(ckey(space.id, msg.channelId, msg.conversationKey), msg.place.id);

    // Triggers see the message first; one that claims it keeps it out of chat (SLK-7).
    for (const fn of [...(listeners.get(lkey(space.id, msg.channelId)) ?? [])]) {
      try {
        if (await fn(msg)) return;
      } catch (err) {
        log.error(
          { channelId: msg.channelId, err },
          "intake listener failed",
        );
      }
    }

    const topLevel = isTopLevelDm(msg);
    const answer = (text: string) => reply(space, msg, text, { topLevel });
    // Before routing: `new` must not open a chat of its own in a fresh Slack thread.
    if (isNewCommand(msg.text)) return answer(NEW_CHAT_HINT);

    let threadId: string | null;
    try {
      threadId = await threadFor(space, msg);
    } catch (err) {
      return answer(`That could not be started: ${plainReason(err, redactor)}`);
    }
    if (!threadId) return answer("No agent is set up to answer here yet.");
    const chat = threadId;
    const by = { userId: rt.owner.userId };
    const cmd = parseCommand(msg.text);
    if (cmd?.command === "stop") {
      const segment = await getCurrentSegment(space, chat);
      const active = segment ? await getActiveRun(space, segment.id) : null;
      if (!active) return answer("Nothing is running.");
      await runs.stop(space, active.id, by);
      return answer("Stopped.");
    }
    if (cmd?.command === "status") {
      const thread = await getThread(space, chat);
      return answer(`Status: ${thread?.state ?? "idle"}.`);
    }
    if (cmd?.command === "clear") {
      const result = await threads.command(space, chat, {
        kind: "clear",
        by,
        ...(cmd.decision ? { decision: cmd.decision } : {}),
      });
      if (result.ok) return answer("Started a fresh conversation.");
      if (result.reason === "busy") return answer("A run is active. Send stop first.");
      return answer(
        `There is unsaved work (${result.files} file${result.files === 1 ? "" : "s"}). Reply "clear commit" or "clear discard".`,
      );
    }

    try {
      const sent = await threads.send(space, chat, {
        text: msg.text,
        origin: {
          kind: "channel",
          channelId: msg.channelId,
          conversationKey: msg.conversationKey,
          senderId: msg.sender.externalId,
        },
        idempotencyKey: `channel:${msg.channelId}:${msg.externalId}`,
      });
      if (sent.kind === "queued") await answer("Queued. It starts when the current run ends.");
    } catch (err) {
      await answer(`That could not be started: ${plainReason(err, redactor)}`);
    }
  }

  const finalText = (run: FinishedRun): string =>
    run.outcome.state === "succeeded"
      ? run.outcome.summary || "Done."
      : `The run ended (${run.outcome.state}${run.outcome.endReason ? `, ${run.outcome.endReason}` : ""}).${run.outcome.summary ? ` ${run.outcome.summary}` : ""}`;

  // The final summary goes back to where the message came from (SLK-3). A direct message's own
  // chat (or an older default chat) is its top level, so answers go there, not into a Slack thread.
  runs.onFinished(async (run: FinishedRun) => {
    if (run.origin.kind === "channel") {
      if (!run.origin.conversationKey) return;
      const threadId = run.threadId;
      const thread = threadId
        ? await getThread(run.space, threadId).catch((err: unknown) => {
            log.warn({ err, threadId }, "could not read a channel run's thread");
            return null;
          })
        : null;
      await reply(run.space, run.origin, finalText(run), {
        topLevel: answersTopLevel(thread, run.origin.channelId),
      });
      return;
    }
    // A run the host started (a child's report woke the lead): answer in Slack when the last
    // person to write in this chat wrote from Slack. Not for a child chat, not for a helper.
    if (run.origin.kind !== "delegation" || run.run.parentRunId || !run.threadId) return;
    const threadId = run.threadId;
    try {
      const thread = await getThread(run.space, threadId);
      if (!thread || thread.kind !== "agent" || thread.parentThreadId) return;
      if ((await lastPersonMessageKind(run.space, threadId)) !== "channel") return;
      const b = await latestChannelBindingOfThread(run.space, threadId);
      if (!b) return;
      await reply(
        run.space,
        { channelId: b.channelId, conversationKey: b.conversationKey },
        finalText(run),
        { topLevel: answersTopLevel(thread, b.channelId) },
      );
    } catch (err) {
      log.warn({ threadId, err }, "could not answer a host run in its channel");
    }
  });

  return {
    receive,
    listen(space, channelId, fn): Disposable {
      const k = lkey(space.id, channelId);
      const set = listeners.get(k) ?? new Set<Listener>();
      listeners.set(k, set);
      set.add(fn);
      return {
        dispose() {
          set.delete(fn);
          if (set.size === 0) listeners.delete(k);
        },
      };
    },
    listeners(spaceId) {
      let n = 0;
      for (const [k, set] of listeners) if (k.startsWith(`${spaceId}:`)) n += set.size;
      return n;
    },
  };
}
