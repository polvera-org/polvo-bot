// Dictation (issue #64, part 2): the composer's microphone. The browser records, and when the owner
// stops it sends the recording once, as the raw request body with its own content type; the Voice
// calls plugin turns it into text with ElevenLabs speech-to-text and its own API key, which never
// leaves the server. The words go back to the box. Nothing here sends a message.
//
// `GET /api/dictation` says whether the microphone records in this space, and why not, so the app
// can point to the plugin's settings before anything is recorded.
//
// What is refused is refused before the body is read: a type no browser records, a declared size
// over the cap, too many recordings in a minute. The audio is never stored or logged.
import type { SpaceRef } from "@polvo/kernel";
import {
  DICTATION_MEDIA_TYPES,
  MAX_DICTATION_BYTES,
  dictationResultSchema,
  dictationStatusSchema,
  isDictationType,
  mediaTypeOf,
  type DictationStatus,
  type DictationUnavailable,
} from "@polvo/shared";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import type { RouteContext, ZApp } from "../../app.js";
import type { ApiDeps } from "../../deps.js";
import { spaceOf, userOf } from "../../http/context.js";
import { ApiError, errorBody, handleError } from "../../http/errors.js";
import { createRateLimiter } from "../../http/rate-limit.js";
import { ElevenLabsControl, isElevenLabsError, type ElevenLabsControlService } from "../../plugins/registry.js";

/** Recordings one account may send per minute. A person dictating sends a few. */
export const DICTATION_RATE_LIMIT = 20;

const MB = Math.round(MAX_DICTATION_BYTES / (1024 * 1024));
const TOO_LARGE = `That recording is larger than ${MB} MB. Record a shorter one.`;
const WRONG_TYPE = "Send the recording as WebM, Ogg or MP4 audio.";

/** What the app says when dictation cannot work here; `details.reason` says which. */
const REFUSALS: Record<DictationUnavailable, string> = {
  off: "Voice input needs the Voice calls plugin. Switch it on in its settings.",
  no_api_key: "Voice input needs an ElevenLabs API key. Add it in the Voice calls plugin's settings.",
};

const refusal = (reason: DictationUnavailable): ApiError => new ApiError("conflict", REFUSALS[reason], { reason });

const controlOf = (deps: ApiDeps): ElevenLabsControlService | null => deps.kernel.services.maybe(ElevenLabsControl) ?? null;

/**
 * The plugin's failures in plain words. The plugin's own message can quote ElevenLabs; this does
 * not. A 5xx keeps the plugin's error as its cause, so the error handler's log line has it.
 */
function apiErrorOf(err: unknown): ApiError | null {
  if (isElevenLabsError(err, "off")) return refusal("off");
  if (isElevenLabsError(err, "no_api_key")) return refusal("no_api_key");
  const upstream = (message: string) => new ApiError("upstream_error", message, undefined, undefined, { cause: err });
  if (isElevenLabsError(err, "network")) return upstream("ElevenLabs could not be reached. Try again in a minute.");
  if (!isElevenLabsError(err, "upstream")) return null;
  const status = typeof err.details?.status === "number" ? err.details.status : 0;
  if (status === 401 || status === 403)
    return upstream("ElevenLabs refused the API key. Check it in the Voice calls plugin's settings.");
  if (status === 429) return upstream("ElevenLabs is busy with this key. Wait a minute and try again.");
  if (status === 400 || status === 422) return upstream("ElevenLabs could not read that recording. Try recording again.");
  return upstream("ElevenLabs could not write out the recording. Try again.");
}

async function statusOf(deps: ApiDeps, space: SpaceRef): Promise<DictationStatus> {
  const control = controlOf(deps);
  if (!control) return { available: false, reason: "off" };
  try {
    const s = await control.status(space);
    return s.apiKeySaved ? { available: true } : { available: false, reason: "no_api_key" };
  } catch (err) {
    if (isElevenLabsError(err, "off")) return { available: false, reason: "off" };
    throw err;
  }
}

export function dictationRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps } = ctx;
  const limiter = createRateLimiter({ limit: DICTATION_RATE_LIMIT, windowMs: 60_000 });

  app.get("/api/dictation", { schema: { response: { 200: dictationStatusSchema } } }, (req) => statusOf(deps, spaceOf(req)));

  // The recording is the body itself, so this route has a parser of its own for the three audio
  // types, in a scope of its own: no other route takes audio.
  void app.register((scope, _opts, done) => {
    scope.addContentTypeParser([...DICTATION_MEDIA_TYPES], { parseAs: "buffer", bodyLimit: MAX_DICTATION_BYTES }, (_req, body, next) =>
      next(null, body),
    );
    // A body that streams past the cap without a length is cut by the parser; say it plainly.
    scope.setErrorHandler((err: FastifyError, req: FastifyRequest, reply: FastifyReply) => {
      if (err.code !== "FST_ERR_CTP_BODY_TOO_LARGE") return handleError(err, req, reply);
      const tooLarge = new ApiError("validation_error", TOO_LARGE, undefined, 413);
      return reply.code(tooLarge.status).send(errorBody(tooLarge.code, tooLarge.message));
    });

    scope.withTypeProvider<ZodTypeProvider>().post(
      "/api/dictation",
      {
        bodyLimit: MAX_DICTATION_BYTES,
        schema: { response: { 200: dictationResultSchema } },
        // After the guard (signed in, in a space), before the body is read.
        async onRequest(req, reply) {
          const hit = limiter.hit(userOf(req).id);
          if (!hit.ok) {
            void reply.header("retry-after", String(hit.retryAfterS));
            throw new ApiError("rate_limited", "Too many recordings in a minute. Wait a moment and try again.");
          }
          if (!isDictationType(req.headers["content-type"])) throw new ApiError("validation_error", WRONG_TYPE, undefined, 415);
          const length = Number(req.headers["content-length"] ?? 0);
          if (length > MAX_DICTATION_BYTES) throw new ApiError("validation_error", TOO_LARGE, undefined, 413);
          // Refused before the upload when the plugin cannot take it.
          const status = await statusOf(deps, spaceOf(req));
          if (!status.available) throw refusal(status.reason ?? "off");
        },
      },
      async (req) => {
        const space = spaceOf(req);
        const audio = req.body;
        if (!Buffer.isBuffer(audio)) throw new ApiError("validation_error", WRONG_TYPE, undefined, 415);
        if (audio.length === 0) throw new ApiError("validation_error", "The recording is empty. Record again.");
        const control = controlOf(deps);
        if (!control) throw refusal("off");
        try {
          const { text } = await control.transcribe(space, new Uint8Array(audio), mediaTypeOf(req.headers["content-type"]));
          return { text: text.trim() };
        } catch (err) {
          // A 5xx is logged once, with its cause, by the error handler.
          throw apiErrorOf(err) ?? err;
        }
      },
    );
    done();
  });
}
