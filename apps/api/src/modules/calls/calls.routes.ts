// Calls (issue #64, voice calls plan §8): the signed-in, space-scoped routes the web app uses to
// reach the Voice calls plugin (`elevenlabs`). The plugin keeps the ElevenLabs API key; nothing
// here sees it.
//
//   GET    /api/calls/voices      the account's voices, for the agent editor's picker
//   GET    /api/calls             the Calls list: the space's calls, newest first (`agentId`), paged
//   POST   /api/calls             starts a call: a conversation token, the call session, the live call
//   GET    /api/calls/:id         one call: its transcript and the work handed off in it, with states
//   DELETE /api/calls/:id         deletes an ended call with its transcript and work
//   GET    /api/calls/:id/events  the call screen's event stream (SSE of `CallEvent`, ends after `ended`)
//   POST   /api/calls/:id/end     hang-up; a second one changes nothing
//   PUT    /api/calls/:id/screen  what the owner sees now (the call screen or another page's name,
//                                 the cards, the one in front), for the talker's next turn
//
// A call is followed, ended and told about the screen only by the owner who placed it; anyone else
// gets the same 404 as for a call that does not exist. The screen report goes to the plugin and
// stays in the live call's memory: never stored, never logged, gone at the hang-up. So does what a
// call starts with for the talker's prompt (`call-context.ts`): the agent's memory, its team and the
// chat's last messages. Listing, reading and deleting a call are open to any member of
// the space, as for chats (any member reads and deletes any chat). The transcript is written by the plugin's talker as the call
// runs (it hears both sides), not sent by the page. A call the page lost (a closed tab) is ended
// by the reaper in `live-calls.ts`, so it does not hold the space's cap of live calls. However a
// call ends, `endLive` writes it up once (`call-write-up.ts`): the transcript in the call session and in
// the agent's chat, or nothing at all for a call nobody spoke in (its session is deleted).
//
// Dictation is `dictation.routes.ts`; ElevenLabs' own route is `voice.routes.ts`, on the voice
// listener.
import { getAgent, getCurrentSegment, getPluginState, getSession, getThread } from "@polvo/db";
import { Audit, type Author, type SpaceRef } from "@polvo/kernel";
import {
  CALL_SCREEN_REPORTS_PER_MINUTE,
  MAX_CALL_SCREEN_BYTES,
  MAX_LIVE_CALLS,
  callDetailSchema,
  callScreenSchema,
  callListQuery,
  callListSchema,
  callStartInput,
  callStartSchema,
  callVoicesSchema,
  type CallEvent,
  type CallRefusal,
  type CallStarted,
  type CallSummary,
  type CallVoice,
  type CallVoices,
} from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import type { ApiDeps } from "../../deps.js";
import { callOriginOf, writeUpCall } from "../../call-write-up.js";
import { callDetailDto, callRowDto } from "../../dto/calls.js";
import { spaceOf, userOf } from "../../http/context.js";
import { ApiError, conflict, invalid, notFound } from "../../http/errors.js";
import { createRateLimiter } from "../../http/rate-limit.js";
import { streamEvents } from "../../http/sse.js";
import { ELEVENLABS_PLUGIN_ID, isElevenLabsError, type ElevenLabsControlService } from "../../plugins/registry.js";
import { callContextOf } from "./call-context.js";
import { CALL_REAPER, createLiveCalls, type LiveCallEntry, type ReapReason } from "./live-calls.js";
import { availabilityOf, controlOf, pluginErrorOf, refusal, type PluginWords } from "./voice-plugin.js";

/** What the voice list says when it cannot be read. */
const VOICES_WORDS: PluginWords = {
  off: "Voices come from the Voice calls plugin. Switch it on in its settings.",
  no_api_key: "Voices need an ElevenLabs API key. Add it in the Voice calls plugin's settings.",
  rejected: "ElevenLabs could not list the voices. Try again.",
  failed: "ElevenLabs could not list the voices. Try again.",
};

/** What starting a call says when ElevenLabs fails. */
const CALL_WORDS: PluginWords = {
  off: "Calls need the Voice calls plugin. Switch it on in its settings.",
  no_api_key: "Calls need an ElevenLabs API key. Add it in the Voice calls plugin's settings.",
  rejected: "ElevenLabs would not start the call. Try again, or press Check in the Voice calls plugin's settings.",
  failed: "ElevenLabs could not start the call. Try again in a minute.",
};

const NO_CALL = "That call was not found.";
const idParam = z.object({ id: z.uuid() });

/** Calls nobody spoke in whose session the hang-up deleted, remembered so a repeat hang-up is still fine. */
const EMPTIED_KEPT = 200;

/** `nextCursor` of the Calls list: the start time of the last call on the page. */
/** A page cursor: the last call's start and id (`<iso>_<id>`); a bare time is read too. */
const callCursorOf = (row: { createdAt: Date; id: string }) => `${row.createdAt.toISOString()}_${row.id}`;

function parseCallCursor(raw: string): { before: Date; beforeId?: string } {
  const [time = "", id] = raw.split("_");
  const at = new Date(time);
  if (Number.isNaN(at.getTime()) || (id !== undefined && !z.uuid().safeParse(id).success))
    throw invalid("That page cursor is not valid.");
  return id ? { before: at, beforeId: id } : { before: at };
}

const callRefusal = (reason: CallRefusal, message: string): ApiError => conflict(message, { reason });

/** The plugin's Default voice setting, or null when it is empty. */
async function defaultVoiceOf(space: SpaceRef): Promise<string | null> {
  const config = (await getPluginState(space, ELEVENLABS_PLUGIN_ID))?.config as Record<string, unknown> | undefined;
  const v = typeof config?.defaultVoice === "string" ? config.defaultVoice.trim() : "";
  return v || null;
}

/** A sample the browser may play: HTTPS only, anything else is dropped. */
function previewOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    // ignore: not a URL, so no sample
    return null;
  }
}

async function voicesOf(deps: ApiDeps, space: SpaceRef): Promise<CallVoices> {
  const status = await availabilityOf(deps, space);
  const control = controlOf(deps);
  if (!status.available || !control) throw refusal(status.reason ?? "off", VOICES_WORDS);
  try {
    const { items, truncated } = await control.voices(space);
    return {
      items: items.map((v): CallVoice => ({
        voiceId: v.voiceId,
        name: v.name,
        category: v.category,
        previewUrl: previewOf(v.previewUrl),
      })),
      truncated,
      defaultVoiceId: await defaultVoiceOf(space),
    };
  } catch (err) {
    // A 5xx is logged once, with its cause, by the error handler.
    throw pluginErrorOf(err, VOICES_WORDS) ?? err;
  }
}

/** The plugin, on with calls switched on in this space; else the refusal in plain words. */
async function callsControl(deps: ApiDeps, space: SpaceRef): Promise<ElevenLabsControlService> {
  const control = controlOf(deps);
  if (!control) throw callRefusal("calls_off", CALL_WORDS.off);
  let status: Awaited<ReturnType<ElevenLabsControlService["status"]>>;
  try {
    status = await control.status(space);
  } catch (err) {
    if (isElevenLabsError(err, "off")) throw callRefusal("calls_off", CALL_WORDS.off);
    throw err;
  }
  if (!status.apiKeySaved) throw callRefusal("calls_off", CALL_WORDS.no_api_key);
  if (!status.callsOn)
    throw callRefusal(
      "calls_off",
      status.callsLockedBecause
        ? `Calls are off: ${status.callsLockedBecause}`
        : "Calls are off in this space. Switch on Calls on in the Voice calls plugin's settings.",
    );
  return control;
}

/** The plugin's failure in plain words; what it cannot do yet is a 409 with its own message. */
function startErrorOf(err: unknown): unknown {
  if (isElevenLabsError(err, "unknown_agent")) return notFound("That agent");
  if (isElevenLabsError(err, "no_fast_model_key")) return callRefusal("no_key", err.message);
  if (isElevenLabsError(err, "not_set_up") || isElevenLabsError(err, "no_voice_url") || isElevenLabsError(err, "no_voice"))
    return callRefusal("calls_off", err.message);
  return pluginErrorOf(err, CALL_WORDS) ?? err;
}

export function callsRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps } = ctx;
  const audit = (space: SpaceRef, row: { actor: Author; action: string; target: string; detail: Record<string, unknown> }) =>
    deps.kernel.services.maybe(Audit)?.write(space, row) ?? Promise.resolve();

  // Calls nobody spoke in, deleted at their hang-up: call id -> the owner who placed it.
  const emptied = new Map<string, string>();

  /**
   * Ends a live call everywhere, once: the plugin (its streams hear `ended`, the work it handed off
   * that is still running stops, and it settles the transcript), the write-up (`call-write-up.ts`:
   * the transcript in the call session and the agent's chat, then the session ends; or the session
   * is deleted when nobody spoke), the audit row.
   */
  async function endLive(e: LiveCallEntry, actor: Author, by: "owner" | ReapReason | "shutdown"): Promise<void> {
    if (!live.remove(e.callId)) return;
    let stopped: string[] = [];
    try {
      stopped = (await controlOf(deps)?.hangUp(e.space, e.conversationId))?.stopped ?? [];
    } catch (err) {
      // The lines stored so far are written up all the same.
      deps.log.warn({ err, callId: e.callId }, "calls: the plugin could not settle a call's transcript");
    }
    try {
      // Shutting down: no summary is waited for (the stop has a grace period); the agent gets the
      // transcript. The next start finds the call written up and adds nothing.
      const done = await writeUpCall(deps, e, new Date(), { summarise: by !== "shutdown", stopped });
      if (done.kind === "empty") {
        emptied.set(e.callId, e.userId);
        if (emptied.size > EMPTIED_KEPT) emptied.delete(emptied.keys().next().value!);
      }
    } catch (err) {
      deps.log.warn({ err, callId: e.callId }, "calls: could not write up a call's transcript");
      await deps.engine.sessions.endCall(e.space, e.callId);
    }
    await audit(e.space, {
      actor,
      action: "call.ended",
      target: e.callId,
      detail: { conversationId: e.conversationId, agentId: e.agentId, by, seconds: Math.round((Date.now() - e.startedAt) / 1000) },
    });
  }

  const live = createLiveCalls({
    timings: { ...CALL_REAPER, ...ctx.callReaper },
    now: () => Date.now(),
    lastTurn(e) {
      try {
        const call = controlOf(deps)?.liveCall(e.space, e.conversationId);
        return call ? (call.lastTurnAt?.getTime() ?? null) : undefined;
      } catch (err) {
        // The plugin is off in the space: the call is not live there any more.
        if (isElevenLabsError(err, "off")) return undefined;
        throw err;
      }
    },
    async reap(e, why) {
      try {
        await endLive(e, { kind: "system" }, why);
        deps.log.info({ spaceId: e.space.id, callId: e.callId, why }, "calls: ended a call the page no longer follows");
      } catch (err) {
        deps.log.warn({ err, spaceId: e.space.id, callId: e.callId }, "calls: could not end an abandoned call");
      }
    },
  });
  live.start();
  // Starts not yet live, per space, so two at once cannot both take the last place.
  const starting = new Map<string, number>();
  // Screen reports, per call.
  const screenLimit = createRateLimiter({ limit: CALL_SCREEN_REPORTS_PER_MINUTE, windowMs: 60_000 });
  app.addHook("onClose", async () => {
    live.stop();
    for (const e of live.all()) {
      await endLive(e, { kind: "system" }, "shutdown").catch((err: unknown) => {
        deps.log.warn({ err, callId: e.callId }, "calls: could not end a call at shutdown");
      });
    }
  });

  app.get("/api/calls/voices", { schema: { response: { 200: callVoicesSchema } } }, (req) => voicesOf(deps, spaceOf(req)));

  app.post("/api/calls", { schema: { body: callStartInput, response: { 201: callStartSchema } } }, async (req, reply) => {
    const space = spaceOf(req);
    const user = userOf(req);
    const control = await callsControl(deps, space);

    const agent = await getAgent(space, req.body.agentId);
    if (!agent || agent.deletedAt) throw notFound("That agent");
    if (!agent.directChat)
      throw callRefusal("no_direct_chat", `${agent.name} only takes work from other agents, so it cannot be called.`);
    if (agent.pausedAt) throw callRefusal("paused", `${agent.name} is paused. Resume it on its page, then call again.`);
    let chatSummary: string | undefined;
    if (req.body.threadId) {
      const thread = await getThread(space, req.body.threadId);
      if (!thread || thread.agentId !== agent.id) throw notFound("That chat");
      chatSummary = (await getCurrentSegment(space, thread.id))?.summary?.trim() || undefined;
    }

    const held = starting.get(space.id) ?? 0;
    if (live.countIn(space.id) + held >= MAX_LIVE_CALLS)
      throw callRefusal("too_many_calls", `This space already has ${MAX_LIVE_CALLS} calls going. Hang up one first.`);
    starting.set(space.id, held + 1);

    // Each step undoes the ones before it when a later one fails: no live call, open session or
    // place in the cap is left behind.
    let sessionId: string | null = null;
    let conversationId: string | null = null;
    try {
      // The agent's memory, its team and the chat's last messages, for the talker's prompt: read
      // only once the start has its place, so a refused start reads nothing.
      const context = await callContextOf(deps, space, agent.id, req.body.threadId ?? null);
      let token: { token: string; conversationId: string };
      try {
        token = await control.conversationToken(space, agent.id);
      } catch (err) {
        throw startErrorOf(err);
      }
      // The chat goes into the session's origin too: the write-up finds it there after a restart.
      sessionId = (
        await deps.engine.sessions.createCall(space, { agentId: agent.id, userId: user.id, threadId: req.body.threadId ?? null })
      ).sessionId;
      control.registerCall(space, {
        conversationId: token.conversationId,
        agentId: agent.id,
        sessionId,
        userId: user.id,
        ...(chatSummary ? { chatSummary } : {}),
        ...context,
      });
      conversationId = token.conversationId;
      live.add({
        space,
        callId: sessionId,
        conversationId,
        agentId: agent.id,
        userId: user.id,
        threadId: req.body.threadId ?? null,
        startedAt: Date.now(),
      });
      await audit(space, {
        actor: { kind: "owner", userId: user.id },
        action: "call.started",
        target: sessionId,
        detail: { conversationId, agentId: agent.id, fromChat: req.body.threadId ?? null },
      });
      const started: CallStarted = {
        callId: sessionId,
        conversationId,
        token: token.token,
        agent: {
          id: agent.id,
          name: agent.name,
          avatarSeed: agent.avatarSeed,
          characterStyle: agent.characterStyle,
          characterLook: agent.characterLook,
        },
      };
      return await reply.code(201).send(started);
    } catch (err) {
      if (sessionId) live.remove(sessionId);
      if (conversationId) control.endCall(space, conversationId);
      if (sessionId)
        await deps.engine.sessions.endCall(space, sessionId).catch((undo: unknown) => {
          req.log.warn({ err: undo, sessionId }, "calls: could not end the session of a call that failed to start");
        });
      throw err;
    } finally {
      const left = (starting.get(space.id) ?? 1) - 1;
      if (left > 0) starting.set(space.id, left);
      else starting.delete(space.id);
    }
  });

  app.get("/api/calls/:id/events", { config: { sse: true }, schema: { params: idParam } }, async (req, reply) => {
    const space = spaceOf(req);
    const e = live.get(req.params.id);
    if (!e || e.space.id !== space.id || e.userId !== userOf(req).id) throw new ApiError("not_found", NO_CALL);
    let feed: AsyncIterable<CallEvent> | null = null;
    try {
      feed = controlOf(deps)?.events(space, e.conversationId) ?? null;
    } catch (err) {
      if (!isElevenLabsError(err, "off")) throw err;
    }
    if (!feed) throw new ApiError("not_found", NO_CALL);
    const unwatch = live.watch(e.callId);
    await streamEvents(req, reply, feed, {
      last: (event) => event.type === "ended",
      onClose: unwatch,
      heartbeatMs: ctx.sseHeartbeatMs,
    });
  });

  app.post("/api/calls/:id/end", { schema: { params: idParam } }, async (req, reply) => {
    const space = spaceOf(req);
    const user = userOf(req);
    const e = live.get(req.params.id);
    if (e) {
      if (e.space.id !== space.id || e.userId !== user.id) throw new ApiError("not_found", NO_CALL);
      await endLive(e, { kind: "owner", userId: user.id }, "owner");
      return reply.code(204).send();
    }
    // Not live (ended already, or this process restarted): the same answer for its owner, and the
    // session is made sure to be ended. A call nobody spoke in has no session left.
    const session = await getSession(space, req.params.id);
    if (!session && emptied.get(req.params.id) === user.id) return reply.code(204).send();
    if (session?.kind !== "call" || callOriginOf(session)?.userId !== user.id) throw new ApiError("not_found", NO_CALL);
    if (!session.endedAt) await deps.engine.sessions.endCall(space, session.id);
    return reply.code(204).send();
  });

  app.put(
    "/api/calls/:id/screen",
    { bodyLimit: MAX_CALL_SCREEN_BYTES, schema: { params: idParam, body: callScreenSchema } },
    async (req, reply) => {
      const space = spaceOf(req);
      const e = live.get(req.params.id);
      if (!e || e.space.id !== space.id || e.userId !== userOf(req).id) throw new ApiError("not_found", NO_CALL);
      const hit = screenLimit.hit(e.callId);
      if (!hit.ok) {
        void reply.header("retry-after", String(hit.retryAfterS));
        throw new ApiError("rate_limited", "Too many screen updates in a minute. Send one when the screen changes.");
      }
      let kept = false;
      try {
        kept = controlOf(deps)?.setScreen(space, e.conversationId, req.body) ?? false;
      } catch (err) {
        // The plugin is off in the space: the call is not live there any more.
        if (!isElevenLabsError(err, "off")) throw err;
      }
      if (!kept) throw new ApiError("not_found", NO_CALL);
      return reply.code(204).send();
    },
  );

  app.get("/api/calls", { schema: { querystring: callListQuery, response: { 200: callListSchema } } }, async (req) => {
    const space = spaceOf(req);
    const q = req.query;
    const cursor = q.before !== undefined ? parseCallCursor(q.before) : undefined;
    const rows = await deps.engine.sessions.listCalls(space, {
      limit: q.limit + 1,
      ...(q.agentId ? { agentId: q.agentId } : {}),
      ...cursor,
    });
    const page = rows.slice(0, q.limit);
    const items: CallSummary[] = page.map((row) => callRowDto(row, { live: live.get(row.id) !== null }));
    const last = page.at(-1);
    return { items, nextCursor: rows.length > q.limit && last ? callCursorOf(last) : null };
  });

  app.get("/api/calls/:id", { schema: { params: idParam, response: { 200: callDetailSchema } } }, async (req) => {
    const d = await deps.engine.sessions.getCall(spaceOf(req), req.params.id);
    if (!d) throw new ApiError("not_found", NO_CALL);
    return callDetailDto(d, { live: live.get(d.session.id) !== null });
  });

  app.delete("/api/calls/:id", { schema: { params: idParam } }, async (req, reply) => {
    const space = spaceOf(req);
    const d = await deps.engine.sessions.getCall(space, req.params.id);
    if (!d) throw new ApiError("not_found", NO_CALL);
    if (live.get(d.session.id) || !d.session.endedAt)
      throw conflict("This call is still going. Hang up first, then delete it.", { reason: "live" });
    // `busy` (work handed off from the call still going) is a 409 through the error handler.
    await deps.engine.sessions.deleteCall(space, d.session.id, { by: { userId: userOf(req).id } });
    return reply.code(204).send();
  });
}
