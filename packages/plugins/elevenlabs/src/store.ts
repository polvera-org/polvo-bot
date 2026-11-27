// What the plugin keeps in each space's `ctx.data` (64 KB of JSON per space and plugin), one key per
// thing, each read through a schema so a value from an older build or a bad write reads as absent:
//
//   key        the voice key's entry: key id, SHA-256 hash, made at. Never the key itself.
//   secret     the ElevenLabs workspace secret that holds the key: its id and name.
//   agents     Polvo agent id -> its ElevenLabs agent: id, the fingerprint of the config last sent,
//              the voice it was sent with, when. About 200 bytes each, so a few hundred fit.
//   check      the last Check: passed or not, when, whether the key worked, what failed, in words.
//   reachedAt  when ElevenLabs last reached the voice route with this space's key (ISO).
//
// No API key, voice key or ElevenLabs token is ever written here.
import type { PluginData, VoiceKeyEntry } from "@polvo/kernel";
import { z } from "zod";

export const DATA = {
  key: "key",
  secret: "secret",
  agents: "agents",
  check: "check",
  reachedAt: "reachedAt",
} as const;

const keySchema = z.object({
  keyId: z.string().regex(/^[0-9a-f]{16}$/),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.string(),
});

const secretSchema = z.object({ id: z.string().min(1), name: z.string().min(1) });
export type StoredSecret = z.infer<typeof secretSchema>;

const agentSchema = z.object({
  elevenAgentId: z.string().min(1),
  fingerprint: z.string().min(1),
  voiceId: z.string().min(1),
  at: z.string(),
});
export type StoredAgent = z.infer<typeof agentSchema>;
const agentsSchema = z.record(z.string(), agentSchema);

const checkSchema = z.object({
  ok: z.boolean(),
  at: z.string(),
  /** Whether ElevenLabs accepted the API key. */
  keyWorks: z.boolean(),
  /** One plain sentence per thing that failed. Empty when it passed. */
  problems: z.array(z.string()),
});
export type StoredCheck = z.infer<typeof checkSchema>;

function read<T>(data: PluginData, key: string, schema: z.ZodType<T>): T | null {
  const r = schema.safeParse(data.get(key));
  return r.success ? r.data : null;
}

export const readKey = (data: PluginData): VoiceKeyEntry | null => read(data, DATA.key, keySchema);
export const readSecret = (data: PluginData): StoredSecret | null => read(data, DATA.secret, secretSchema);
export const readAgents = (data: PluginData): Record<string, StoredAgent> =>
  read(data, DATA.agents, agentsSchema) ?? {};
export const readCheck = (data: PluginData): StoredCheck | null => read(data, DATA.check, checkSchema);
export const readReachedAt = (data: PluginData): string | null => read(data, DATA.reachedAt, z.string());

/** Writes one agent's entry, or removes it (`null`). */
export async function writeAgent(data: PluginData, agentId: string, entry: StoredAgent | null): Promise<void> {
  const next = { ...readAgents(data) };
  if (entry) next[agentId] = entry;
  else delete next[agentId];
  await data.set(DATA.agents, Object.keys(next).length ? next : undefined);
}
