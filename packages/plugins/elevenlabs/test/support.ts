// One test host with the plugin pointed at a fake ElevenLabs, and the handles the tests use.
import { VoiceKeys, type SpaceRef, type VoiceKeyStore } from "@polvo/kernel";
import { createTestHost, type TestHost } from "@polvo/kernel/testing";

import { ElevenLabsControl, type ElevenLabsControlService, type ElevenLabsPluginOptions, type VoiceAgent } from "../src/index.js";
import {
  bodyText,
  createElevenLabsPluginForFake,
  createFakeConversation,
  createFakeElevenLabs,
  type FakeConversation,
  type FakeElevenLabs,
} from "../src/testing/index.js";

export interface Env {
  fake: FakeElevenLabs;
  host: TestHost;
  apiKey: string;
  control: ElevenLabsControlService;
  keys: VoiceKeyStore;
  /** The Polvo agents the plugin sees, by id. */
  agents: Map<string, VoiceAgent>;
  action(id: string, space?: SpaceRef): Promise<{ ok: boolean; message: string }>;
  /** The plugin's `ctx.data` in a space, as stored. */
  data(space?: SpaceRef): Record<string, unknown>;
  /** The value ElevenLabs holds in a space's secret: the voice key. */
  voiceKey(space?: SpaceRef): string;
  close(): Promise<void>;
}

export async function setup(
  o: { config?: Record<string, unknown>; noApiKey?: boolean; over?: ElevenLabsPluginOptions } = {},
): Promise<Env> {
  const fake = await createFakeElevenLabs();
  const apiKey = fake.addKey();
  const agents = new Map<string, VoiceAgent>([
    ["agent-1", { id: "agent-1", name: "Ori", voiceId: null }],
    ["agent-2", { id: "agent-2", name: "Kepler", voiceId: "voice_adam" }],
  ]);
  const plugin = createElevenLabsPluginForFake(fake, {
    agentOf: (_space, id) => Promise.resolve(agents.get(id) ?? null),
    ...o.over,
  });
  const host = await createTestHost({
    plugins: [plugin],
    config: { elevenlabs: { defaultVoice: "voice_rachel", ...o.config } },
    secrets: { elevenlabs: o.noApiKey ? {} : { apiKey } },
  });
  const env: Env = {
    fake,
    host,
    apiKey,
    agents,
    control: host.kernel.services.get(ElevenLabsControl),
    keys: host.kernel.services.get(VoiceKeys),
    action: (id, space = host.space) => host.kernel.action(space.id, "elevenlabs", id),
    data: (space = host.space) => host.store.rows.get(space.id)?.find((r) => r.pluginId === "elevenlabs")?.data ?? {},
    voiceKey(space = host.space) {
      const secret = env.data(space).secret as { id: string } | undefined;
      const value = secret ? fake.secrets.get(secret.id)?.value : undefined;
      if (!value) throw new Error("no voice key on the fake for this space");
      return value;
    },
    async close() {
      await host.dispose();
      await fake.close();
    },
  };
  return env;
}

/** Every log line with the messages of the errors it carries, as one string. */
export function logText(host: TestHost): string {
  const errs = host.log.entries.flatMap((e) => {
    const out: string[] = [];
    let err: unknown = e.data.err;
    while (err instanceof Error) {
      out.push(err.message, JSON.stringify((err as { details?: unknown }).details ?? null));
      err = err.cause;
    }
    return out;
  });
  return `${host.log.text()}\n${errs.join("\n")}`;
}

/**
 * ElevenLabs' side of a live call, straight to `VoiceControl.respond` (no HTTP). `signal`: what the
 * route would abort when ElevenLabs drops a request. A conversation that is not live throws.
 */
export function conversation(
  env: Env,
  conversationId: string,
  o: { signal?: () => AbortSignal; toolOutput?: (c: { name: string; arguments: string }) => string } = {},
): FakeConversation {
  return createFakeConversation({
    ...(o.toolOutput ? { toolOutput: o.toolOutput } : {}),
    send: async (body) => {
      const signal = o.signal?.() ?? new AbortController().signal;
      const reply = await env.control.respond({ space: env.host.space, conversationId, body, signal });
      if (!reply) throw new Error(`no live call ${conversationId}`);
      return await bodyText(reply.body);
    },
  });
}
