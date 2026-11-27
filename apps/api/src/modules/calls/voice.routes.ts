// `POST /v1/responses`: ElevenLabs' custom LLM calls this for each turn of a call (voice calls plan
// §4). It is served on the voice listener only (`createVoiceApp`, POLVO_VOICE_URL), never on the
// app's own listener, so the app's guard, CSRF rule and public paths do not apply and are not
// changed. Two locks instead, both before the plugin sees anything:
//
//   1. The voice key, `Authorization: Bearer pvk_<key id>_<secret>`, checked before the body is
//      read. The key id finds the space; only a hash is stored (`@polvo/kernel`'s `checkVoiceKey`).
//   2. A live call: the plugin (`VoiceControl`) answers only for a call this space started and has
//      not ended, by the `X-Conversation-Id` ElevenLabs sends. For a caller with the key, no
//      header or no live call is a 404, the same 404 as any other path, so a leaked key alone
//      learns nothing. A caller without the key gets 401 whenever a plugin provides the keys, and
//      404 when none does; the plugin is bundled, so a 401 tells a stranger that voice is on
//      (POLVO_VOICE_URL is set). Accepted (review note 3).
//
// The key is checked before the rate limit, and the two have their own buckets: refused keys per
// client address, accepted ones per key (review SF-1).
//
// A request whose key passed writes an audit row (one per key and conversation per minute: a call
// makes a few requests per turn, and the log is append-only) and tells the plugin ElevenLabs
// reached Polvo (its health line). The key itself is never logged: the logger drops the authorization
// header, and the redactor masks the `pvk_` shape anywhere else.
import { Readable } from "node:stream";

import { Audit, VoiceControl, VoiceKeys, checkVoiceKey } from "@polvo/kernel";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { spaceOf } from "../../http/context.js";
import { ApiError, PLAIN_NOT_FOUND } from "../../http/errors.js";
import { createRateLimiter } from "../../http/rate-limit.js";

/** The largest request body read: a whole call's transcript fits many times over. */
export const VOICE_BODY_LIMIT = 1024 * 1024;
/**
 * Requests per minute in each bucket: refused keys per client address, accepted ones per key. A
 * call makes a few per turn.
 */
export const VOICE_RATE_LIMIT = 300;

const CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** One `voice.key_used` row per key and conversation in this long. */
export const VOICE_AUDIT_EVERY_MS = 60_000;

export interface VoiceRouteContext extends Pick<RouteContext, "deps"> {
  /** Requests per minute in each bucket. Default {@link VOICE_RATE_LIMIT}. */
  rateLimit?: number;
}

/** The same 404 as any other path or method on the voice listener. */
const notFound = (): ApiError => new ApiError("not_found", PLAIN_NOT_FOUND);

/** The bearer token of an `Authorization` header, or null. */
function bearerOf(header: string | undefined): string | null {
  const m = /^Bearer ([^\s]+)$/.exec(header ?? "");
  return m ? m[1]! : null;
}

function conversationIdOf(req: FastifyRequest): string | null {
  const raw = req.headers["x-conversation-id"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && CONVERSATION_ID_RE.test(value) ? value : null;
}

export function voiceRoutes(app: ZApp, ctx: VoiceRouteContext): void {
  const { deps } = ctx;
  // Two buckets, so strangers sending bad keys fill only their own. Behind Tailscale Funnel on a
  // desktop every caller, ElevenLabs included, arrives from 127.0.0.1: one shared bucket would let
  // anyone lock the real key out (review SF-1).
  const refused = createRateLimiter({ limit: ctx.rateLimit ?? VOICE_RATE_LIMIT, windowMs: 60_000 });
  const accepted = createRateLimiter({ limit: ctx.rateLimit ?? VOICE_RATE_LIMIT, windowMs: 60_000 });
  // When each key and conversation last wrote its audit row. Only keys that passed reach it.
  const audited = new Map<string, number>();
  const dueForAudit = (id: string, now: number): boolean => {
    const last = audited.get(id);
    if (last !== undefined && now - last < VOICE_AUDIT_EVERY_MS) return false;
    if (audited.size >= 1000) for (const [k, at] of audited) if (now - at >= VOICE_AUDIT_EVERY_MS) audited.delete(k);
    audited.set(id, now);
    return true;
  };

  app.post(
    "/v1/responses",
    {
      schema: { body: z.record(z.string(), z.unknown()) },
      bodyLimit: VOICE_BODY_LIMIT,
      // Before the body is read: a request without a good key costs a header, not a megabyte.
      async onRequest(req, reply) {
        // Voice is off until a plugin keeps the keys and the calls.
        const keys = deps.kernel.services.maybe(VoiceKeys);
        if (!keys || !deps.kernel.services.maybe(VoiceControl)) throw notFound();
        // The key before the limit: one map read and one SHA-256. Refused keys count per client
        // address, accepted ones per key, so a flood of bad keys never slows the good one.
        const presented = bearerOf(req.headers.authorization);
        const check = presented ? await checkVoiceKey(keys, presented) : ({ ok: false, reason: "missing" } as const);
        const hit = check.ok ? accepted.hit(check.keyId) : refused.hit(req.ip);
        if (!hit.ok) {
          void reply.header("retry-after", String(hit.retryAfterS));
          throw new ApiError("rate_limited", "Too many requests. Wait a minute and try again.");
        }
        if (!check.ok) {
          req.log.info({ reason: check.reason }, "voice request refused: no valid key");
          throw new ApiError("unauthenticated", "A valid voice key is required.");
        }
        const conversationId = conversationIdOf(req);
        const auditId = `${check.keyId} ${conversationId ?? ""}`;
        if (dueForAudit(auditId, Date.now()))
          try {
            await deps.kernel.services.maybe(Audit)?.write(check.space, {
              actor: { kind: "system" },
              action: "voice.key_used",
              target: check.keyId,
              detail: { conversationId },
            });
          } catch (err) {
            // The space is closing or gone (its scope outlived it by a moment): nothing to answer
            // for, so the same 401 as an unknown key, never a 500. The next request tries again.
            audited.delete(auditId);
            req.log.warn({ err, spaceId: check.space.id }, "voice request refused: the audit row could not be written");
            throw new ApiError("unauthenticated", "A valid voice key is required.");
          }
        req.space = check.space;
      },
    },
    async (req, reply) => {
      // First, before any await: ElevenLabs may drop the request while `reached` runs (or already
      // did, during the audit write), and a turn nobody waits for must not run to its end.
      const abort = new AbortController();
      reply.raw.on("close", () => {
        if (!reply.raw.writableFinished) abort.abort();
      });
      if (req.raw.socket.destroyed) abort.abort();
      const space = spaceOf(req);
      const control = deps.kernel.services.maybe(VoiceControl);
      if (!control) throw notFound();
      try {
        await control.reached(space, new Date());
      } catch (err) {
        req.log.warn({ err, spaceId: space.id }, "voice: recording that ElevenLabs reached the route failed");
      }
      const conversationId = conversationIdOf(req);
      if (!conversationId) throw notFound();

      const answer = await control.respond({ space, conversationId, body: req.body, signal: abort.signal });
      if (!answer) throw notFound();
      void reply
        .code(answer.status ?? 200)
        .header("content-type", answer.contentType)
        .header("cache-control", "no-store");
      return reply.send(typeof answer.body === "string" ? answer.body : Readable.from(answer.body));
    },
  );
}
