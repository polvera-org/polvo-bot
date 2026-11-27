// The voice route's seams, faked: a key store in memory (one entry per space, as the plugin keeps
// it) and a `VoiceControl` whose live calls a test opens and ends. What the route handed over is
// recorded.
import type { SpaceRef } from "../kernel.js";
import type { VoiceControlService, VoiceKeyEntry, VoiceKeyStore, VoiceReply, VoiceRequest } from "../points/voice.js";

export interface MemoryVoiceKeys extends VoiceKeyStore {
  /** The stored entries, by space id. */
  entries: Map<string, { space: SpaceRef; entry: VoiceKeyEntry }>;
}

/** A key store in memory. `put` replaces the space's entry, and with it the old key id. */
export function createMemoryVoiceKeys(): MemoryVoiceKeys {
  const entries = new Map<string, { space: SpaceRef; entry: VoiceKeyEntry }>();
  return {
    entries,
    lookup(keyId) {
      for (const e of entries.values()) if (e.entry.keyId === keyId) return Promise.resolve({ ...e });
      return Promise.resolve(null);
    },
    put(space, entry) {
      entries.set(space.id, { space, entry: { ...entry } });
      return Promise.resolve();
    },
  };
}

export interface FakeVoiceControl extends VoiceControlService {
  /** Opens a live call: `respond` answers for it with `reply` (default: one SSE frame and done). */
  open(spaceId: string, conversationId: string, reply?: (req: VoiceRequest) => VoiceReply): void;
  end(spaceId: string, conversationId: string): void;
  /** Every request handed to `respond`, live call or not. */
  requests: VoiceRequest[];
  /** The last `reached` time, by space id. */
  lastReached: Map<string, Date>;
}

/** `parts` as a stream, one at a time. */
async function* streamOf(parts: string[]): AsyncIterable<string> {
  for (const part of parts) yield await Promise.resolve(part);
}

const DEFAULT_REPLY = (): VoiceReply => ({
  contentType: "text/event-stream",
  body: streamOf([
    'data: {"type":"response.output_text.delta","delta":"hello"}\n\n',
    'data: {"type":"response.completed"}\n\n',
  ]),
});

export function createFakeVoiceControl(): FakeVoiceControl {
  const calls = new Map<string, (req: VoiceRequest) => VoiceReply>();
  const requests: VoiceRequest[] = [];
  const lastReached = new Map<string, Date>();
  const keyOf = (spaceId: string, conversationId: string) => `${spaceId}\n${conversationId}`;
  return {
    requests,
    lastReached,
    open(spaceId, conversationId, reply = DEFAULT_REPLY) {
      calls.set(keyOf(spaceId, conversationId), reply);
    },
    end(spaceId, conversationId) {
      calls.delete(keyOf(spaceId, conversationId));
    },
    reached(space, at) {
      lastReached.set(space.id, at);
    },
    respond(req) {
      requests.push(req);
      const reply = calls.get(keyOf(req.space.id, req.conversationId));
      return Promise.resolve(reply ? reply(req) : null);
    },
  };
}
