// The Check button, the health line and the lock on "Calls on" (voice calls plan §4, §10).
//
// Check asks ElevenLabs one cheap question with the key, and looks at what Polvo knows itself: set
// up done, the voice address set, and whether the host's `FastModel` finds a key (`ready`; "not
// checked" where no fast model is provided). The result is kept in `ctx.data`, and "Calls on" may be on
// only while the last check passed and the voice address is still set.
//
// Health makes no network call: it reports the last check, and when ElevenLabs last reached the
// voice route ("ElevenLabs last reached Polvo at <time>" or "not yet"). There is no way to ask
// ElevenLabs whether it can reach a custom LLM, so that is a fact seen, not a probe.
import type { PluginHealth, SettingLock } from "@polvo/kernel";

import { isElevenLabsError } from "./errors.js";
import type { ActionAnswer } from "./keys.js";
import { fastModelStatus, hasApiKey, withApi, type PluginState, type Scope } from "./scope.js";
import { DATA, readCheck, readKey, readReachedAt, readSecret, type StoredCheck } from "./store.js";

/** The toggle that the lock guards. */
export const CALLS_FIELD = "calls";

const FAST_MODEL_WORDS = {
  found: "found",
  some_agents: "found for some agents only",
  missing: "not found",
  not_checked: "not checked yet",
} as const;


/** The Check button. */
export async function runCheck(s: Scope): Promise<ActionAnswer> {
  const problems: string[] = [];
  let keyWorks = false;
  if (!(await hasApiKey(s))) problems.push("No ElevenLabs API key is saved.");
  else {
    try {
      await withApi(s, (api) => api.checkKey());
      keyWorks = true;
    } catch (err) {
      if (!isElevenLabsError(err)) s.ctx.log.warn({ err }, "elevenlabs: the key check failed");
      problems.push(isElevenLabsError(err) ? err.message : "The ElevenLabs key could not be checked.");
    }
  }
  if (!readKey(s.ctx.data) || !readSecret(s.ctx.data)) problems.push("Voice calls are not set up yet: press Set up.");
  if (!s.deps.env().voiceUrl) problems.push("The voice address is not set: set POLVO_VOICE_URL and restart Polvo.");
  const fast = await fastModelStatus(s);
  if (fast === "missing") problems.push("No fast-model key was found: add an OpenRouter key under Keys & logins.");

  const check: StoredCheck = { ok: problems.length === 0, at: s.deps.now().toISOString(), keyWorks, problems };
  try {
    await s.ctx.data.set(DATA.check, check);
  } catch (err) {
    s.ctx.log.error({ err }, "elevenlabs: the check's result was not stored");
    return { ok: false, message: "The check ran, but Polvo could not keep its result. Try again." };
  }
  if (!check.ok) return { ok: false, message: `Check failed. ${problems.join(" ")}` };
  const fastLine =
    fast === "found"
      ? "The fast-model key was found."
      : fast === "some_agents"
        ? "The fast-model key was found for some agents only: calls work with agents that may use it."
        : "The fast-model key is not checked yet.";
  return { ok: true, message: `Check passed: the ElevenLabs key works, set up is done and the voice address is set. ${fastLine}` };
}

/** "ElevenLabs last reached Polvo at <time>" or "not yet": in memory first, then what was stored. */
export function reachedLine(state: PluginState, s: Scope): string {
  const at = state.reached.get(s.space.id)?.at.toISOString() ?? readReachedAt(s.ctx.data);
  return at ? `ElevenLabs last reached Polvo at ${at}.` : "ElevenLabs has not reached Polvo yet.";
}

export async function healthOf(state: PluginState, s: Scope): Promise<PluginHealth> {
  const check = readCheck(s.ctx.data);
  const voiceUrl = s.deps.env().voiceUrl;
  const setUp = Boolean(readKey(s.ctx.data) && readSecret(s.ctx.data));
  const hasKey = await hasApiKey(s);
  const fast = await fastModelStatus(s);
  const reached = reachedLine(state, s);
  const detail: Record<string, string> = {
    "ElevenLabs key": !hasKey
      ? "not saved"
      : !check
        ? "not checked yet"
        : check.keyWorks
          ? `works (checked ${check.at})`
          : `failed at the last check (${check.at})`,
    "fast-model key": FAST_MODEL_WORDS[fast],
    "voice address": voiceUrl ?? "not set (POLVO_VOICE_URL)",
    "set up": setUp ? "done" : "not yet",
    "last reached": reached,
  };
  if (!hasKey) return { status: "unavailable", message: "No ElevenLabs API key yet. Add it, then press Set up.", detail };
  if (!setUp) return { status: "unavailable", message: "Not set up yet. Press Set up.", detail };
  if (!voiceUrl)
    return { status: "unavailable", message: "The voice address is not set. Set POLVO_VOICE_URL and restart Polvo.", detail };
  if (!check) return { status: "degraded", message: `Not checked yet. Press Check. ${reached}`, detail };
  if (!check.ok) return { status: "degraded", message: `The last check failed. ${check.problems.join(" ")}`, detail };
  return { status: "ok", message: `Ready for calls. ${reached}`, detail };
}

/** "Calls on" only while the last check passed and the voice address is set. */
export function callsLock(s: Scope): SettingLock | null {
  const check = readCheck(s.ctx.data);
  if (!s.deps.env().voiceUrl)
    return { reason: "The voice address is not set. Set POLVO_VOICE_URL, restart Polvo, then press Check.", final: true };
  if (!check) return { reason: "Press Check first: calls can be switched on once a check passes.", final: false };
  if (!check.ok) return { reason: "The last check failed. Fix what it says, then press Check.", final: true };
  return null;
}

/** Whether calls are on now: switched on, and not locked. */
export const callsOn = (s: Scope): boolean => s.ctx.config[CALLS_FIELD] === true && callsLock(s) === null;
