// Channel intake (architecture 3.3): what happens to a message a channel plugin received. The
// plugin does transport only; the owner gate, dedup, rate limit, commands, routing to a thread and
// the reply are here.
import { PluginFailures, guard, inboundMessageSchema } from "@polvo/kernel";
import type { ChannelIntake, Disposable, InboundMessage, SpaceRef } from "@polvo/kernel";
import {
  bindChannel,
  claimInbound,
  getActiveRun,
  getChannelBinding,
  getCurrentSegment,
  getSession,
  getSpaceSettings,
  getThread,
  listAgents,
  setChannelPlace,
} from "@polvo/db";

import type { EngineAudit } from "../audit/index.js";
import { inSpace } from "../core/context.js";
import type { EngineDeps, Spaces } from "../core/context.js";
import { clip } from "../core/util.js";
import type { EngineRuns, FinishedRun } from "../runs/index.js";
import type { EngineThreads, WorkDecision } from "../threads/service.js";

export interface EngineIntake extends ChannelIntake {
  /** Listeners registered for a space, for tests and the health view. */
  listeners(spaceId: string): number;
}

type Listener = (msg: InboundMessage) => Promise<boolean>;

const COMMANDS = ["stop", "status", "new", "clear"] as const;
type Command = (typeof COMMANDS)[number];

function parseCommand(text: string): { command: Command; decision?: WorkDecision } | null {
  const words = text.trim().toLowerCase().replace(/^\//, "").split(/\s+/);
  if (words.length > 2 || !COMMANDS.includes(words[0] as Command)) return null;
  const second = words[1];
  if (second !== undefined && second !== "commit" && second !== "discard") return null;
  return { command: words[0] as Command, ...(second ? { decision: second } : {}) };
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

  async function reply(
    space: SpaceRef,
    msg: Pick<InboundMessage, "channelId" | "conversationKey">,
    text: string,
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
      const stored = await inSpace(space, (db) =>
        getChannelBinding(db, msg.channelId, msg.conversationKey),
      ).catch(() => null);
      if (stored?.placeId) places.set(k, (placeId = stored.placeId));
    }
    if (!channel || !registered || !placeId) return;
    const failures = deps.services.maybe(PluginFailures);
    try {
      // The channel is plugin code: a slow Slack call must not stall the reply path (H-02).
      await guard(registered.pluginId, "channel.send", () =>
        channel.send({
          conversationKey: msg.conversationKey,
          placeId,
          text: clip(redactor.redact(text), channel.capabilities.maxTextLen),
        }),
      );
      failures?.ok(space.id, registered.pluginId, "channel.send");
    } catch (err) {
      failures?.report(space.id, registered.pluginId, "channel.send", err);
      log.warn(
        { channelId: msg.channelId, err: redactor.redactError(err) },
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

  /** The thread a conversation talks to: the one it is bound to, else the space's default agent's. */
  async function threadFor(space: SpaceRef, msg: InboundMessage): Promise<string | null> {
    const bound = await inSpace(space, async (db) => {
      const binding = await getChannelBinding(db, msg.channelId, msg.conversationKey);
      if (binding && binding.placeId !== msg.place.id)
        await setChannelPlace(db, msg.channelId, msg.conversationKey, msg.place.id);
      const session = binding ? await getSession(db, binding.sessionId) : null;
      return session?.threadId ?? null;
    });
    if (bound) return bound;
    const agentId = await inSpace(space, async (db) => {
      const settings = await getSpaceSettings(db);
      if (settings.defaultAgentId) return settings.defaultAgentId;
      return (await listAgents(db, { directChatOnly: true }))[0]?.id ?? null;
    });
    if (!agentId) return null;
    const ref = await threads.open(space, agentId);
    await inSpace(space, (db) =>
      bindChannel(db, {
        channelId: msg.channelId,
        conversationKey: msg.conversationKey,
        sessionId: ref.sessionId,
        placeId: msg.place.id,
      }),
    );
    return ref.threadId;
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
    if (!(await inSpace(space, (db) => claimInbound(db, msg.channelId, msg.externalId)))) return;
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
          { channelId: msg.channelId, err: redactor.redactError(err) },
          "intake listener failed",
        );
      }
    }

    const threadId = await threadFor(space, msg);
    if (!threadId) return reply(space, msg, "No agent is set up to answer here yet.");
    const by = { userId: rt.owner.userId };
    const cmd = parseCommand(msg.text);
    if (cmd?.command === "stop") {
      const active = await inSpace(space, async (db) => {
        const segment = await getCurrentSegment(db, threadId);
        return segment ? getActiveRun(db, segment.id) : null;
      });
      if (!active) return reply(space, msg, "Nothing is running.");
      await runs.stop(space, active.id, by);
      return reply(space, msg, "Stopped.");
    }
    if (cmd?.command === "status") {
      const thread = await inSpace(space, (db) => getThread(db, threadId));
      return reply(space, msg, `Status: ${thread?.state ?? "idle"}.`);
    }
    if (cmd?.command === "new" || cmd?.command === "clear") {
      const result = await threads.command(space, threadId, {
        kind: cmd.command,
        by,
        ...(cmd.decision ? { decision: cmd.decision } : {}),
      });
      if (result.ok) return reply(space, msg, "Started a fresh conversation.");
      if (result.reason === "busy") return reply(space, msg, "A run is active. Send stop first.");
      return reply(
        space,
        msg,
        `There is unsaved work (${result.files} file${result.files === 1 ? "" : "s"}). Reply "${cmd.command} commit" or "${cmd.command} discard".`,
      );
    }

    try {
      const sent = await threads.send(space, threadId, {
        text: msg.text,
        origin: { kind: "channel", channelId: msg.channelId, conversationKey: msg.conversationKey },
        idempotencyKey: `channel:${msg.channelId}:${msg.externalId}`,
      });
      if (sent.kind === "queued")
        await reply(space, msg, "Queued. It starts when the current run ends.");
    } catch (err) {
      await reply(space, msg, `That could not be started: ${redactor.redactError(err)}`);
    }
  }

  // The final summary goes back to where the message came from (SLK-3).
  runs.onFinished(async (run: FinishedRun) => {
    if (run.origin.kind !== "channel" || !run.origin.conversationKey) return;
    const text =
      run.outcome.state === "succeeded"
        ? run.outcome.summary || "Done."
        : `The run ended (${run.outcome.state}${run.outcome.endReason ? `, ${run.outcome.endReason}` : ""}).${run.outcome.summary ? ` ${run.outcome.summary}` : ""}`;
    await reply(run.space, run.origin, text);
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
