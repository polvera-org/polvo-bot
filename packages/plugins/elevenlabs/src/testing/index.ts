// @polvo/plugin-elevenlabs/testing: a fake ElevenLabs (its API, and its side of a call's Responses
// exchange) and a plugin pointed at it.
import type { Plugin } from "@polvo/kernel";

import { createElevenLabsPlugin, type ElevenLabsPluginOptions } from "../plugin.js";
import type { VoiceAgent } from "../scope.js";
import type { FakeElevenLabs } from "./fake-elevenlabs.js";

export {
  createFakeElevenLabs,
  type FakeElevenLabs,
  type FakeRequest,
  type FakeVoiceEntry,
} from "./fake-elevenlabs.js";
export {
  bodyText,
  createFakeConversation,
  overHttp,
  parseResponses,
  type FakeConversation,
  type ResponsesFrame,
  type ResponsesTurn,
  type SendResponses,
} from "./fake-conversation.js";

/** The voice address the plugin for the fake uses unless told otherwise. */
export const FAKE_VOICE_URL = "https://voice.example.test";

/**
 * The plugin talking to a fake ElevenLabs, with a voice address set and, unless `agentOf` is
 * given, every agent id answering as an agent of that name with no voice of its own.
 */
export function createElevenLabsPluginForFake(fake: FakeElevenLabs, over: ElevenLabsPluginOptions = {}): Plugin {
  const anyAgent = (_space: unknown, agentId: string): Promise<VoiceAgent> =>
    Promise.resolve({ id: agentId, name: `Agent ${agentId}`, voiceId: null });
  return createElevenLabsPlugin({ apiBase: fake.apiBase, voiceUrl: FAKE_VOICE_URL, agentOf: anyAgent, ...over });
}
