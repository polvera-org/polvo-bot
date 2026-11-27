// Calls (issue #64, voice calls plan §8): the signed-in, space-scoped routes the web app uses to
// reach the Voice calls plugin (`elevenlabs`). The plugin keeps the ElevenLabs API key; nothing
// here sees it.
//
//   GET /api/calls/voices   the account's voices, for the agent editor's picker
//
// The call itself (start, events, tool results, hang-up, the list) comes next, in this file.
// Dictation is `dictation.routes.ts`; ElevenLabs' own route is `voice.routes.ts`, on the voice
// listener.
import { getPluginState } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { callVoicesSchema, type CallVoice, type CallVoices } from "@polvo/shared";

import type { RouteContext, ZApp } from "../../app.js";
import type { ApiDeps } from "../../deps.js";
import { spaceOf } from "../../http/context.js";
import { ELEVENLABS_PLUGIN_ID } from "../../plugins/registry.js";
import { availabilityOf, controlOf, pluginErrorOf, refusal, type PluginWords } from "./voice-plugin.js";

/** What the voice list says when it cannot be read. */
const VOICES_WORDS: PluginWords = {
  off: "Voices come from the Voice calls plugin. Switch it on in its settings.",
  no_api_key: "Voices need an ElevenLabs API key. Add it in the Voice calls plugin's settings.",
  rejected: "ElevenLabs could not list the voices. Try again.",
  failed: "ElevenLabs could not list the voices. Try again.",
};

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

export function callsRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps } = ctx;

  app.get("/api/calls/voices", { schema: { response: { 200: callVoicesSchema } } }, (req) => voicesOf(deps, spaceOf(req)));
}
