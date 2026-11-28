// Check, health in plain words, and the lock on "Calls on" (voice calls plan §4, §10).
import { FastModel } from "@polvo/kernel";
import { createFakeFastModel } from "@polvo/kernel/testing";
import { afterEach, describe, expect, it } from "vitest";

import { setup, type Env } from "./support.js";

let env: Env;
afterEach(() => env.close());

const health = () => env.host.kernel.health(env.host.space.id, "elevenlabs");
const locks = () => env.host.kernel.settingLocks(env.host.space.id, "elevenlabs");

describe("health", () => {
  it("says what is missing, step by step, without asking ElevenLabs", async () => {
    env = await setup({ noApiKey: true });
    expect(await health()).toEqual({
      status: "unavailable",
      message: "No ElevenLabs API key yet. Add it, then press Set up.",
      detail: {
        "ElevenLabs key": "not saved",
        "fast-model key": "not checked yet",
        "voice address": "https://voice.example.test",
        "set up": "not yet",
        "last reached": "ElevenLabs has not reached Polvo yet.",
      },
    });
    env.host.secrets("elevenlabs").set("apiKey", env.apiKey);
    expect(await health()).toMatchObject({ status: "unavailable", message: "Not set up yet. Press Set up." });
    await env.action("setUp");
    expect(await health()).toMatchObject({
      status: "degraded",
      message: "Not checked yet. Press Check. ElevenLabs has not reached Polvo yet.",
      detail: { "ElevenLabs key": "not checked yet", "set up": "done" },
    });
    expect(env.fake.calls("GET", "/v1/convai/agents")).toHaveLength(0);
  });

  it("is ready after a passed check, and says when ElevenLabs last reached Polvo", async () => {
    env = await setup();
    await env.action("setUp");
    const r = await env.action("check");
    expect(r).toEqual({
      ok: true,
      message:
        "Check passed: the ElevenLabs key works, set up is done and the voice address is set. The fast-model key is not checked yet.",
    });
    expect(env.fake.calls("GET", "/v1/convai/agents")[0]!.query).toEqual({ page_size: "1" });
    const h = await health();
    expect(h).toMatchObject({ status: "ok", message: "Ready for calls. ElevenLabs has not reached Polvo yet." });
    expect(h.detail?.["ElevenLabs key"]).toMatch(/^works \(checked /);
    await env.control.reached(env.host.space, new Date("2026-11-27T09:15:00.000Z"));
    expect((await health()).message).toBe("Ready for calls. ElevenLabs last reached Polvo at 2026-11-27T09:15:00.000Z.");
  });

  it("reports a failed check, and the reason ElevenLabs gave", async () => {
    env = await setup();
    await env.action("setUp");
    env.fake.revoke(env.apiKey);
    const r = await env.action("check");
    expect(r.ok).toBe(false);
    expect(r.message).toBe("Check failed. ElevenLabs refused the API key: Invalid API key.");
    expect(await health()).toMatchObject({
      status: "degraded",
      message: "The last check failed. ElevenLabs refused the API key: Invalid API key.",
      detail: { "ElevenLabs key": expect.stringMatching(/^failed at the last check/) as unknown },
    });
  });

  it("names the missing voice address", async () => {
    env = await setup({ over: { voiceUrl: null } });
    await env.action("setUp");
    expect(await health()).toMatchObject({
      status: "unavailable",
      message: "The voice address is not set. Set POLVO_VOICE_URL and restart Polvo.",
      detail: { "voice address": "not set (POLVO_VOICE_URL)" },
    });
    expect((await env.action("check")).message).toMatch(/voice address is not set/);
  });

  it("asks the fast model whether a key is found", async () => {
    const fastModel = createFakeFastModel({ ready: "No OpenRouter key is set." });
    env = await setup({ over: { fastModel } });
    await env.action("setUp");
    const r = await env.action("check");
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/No fast-model key was found/) as unknown });
    expect((await health()).detail?.["fast-model key"]).toBe("not found");

    fastModel.setReady(true);
    expect(await env.action("check")).toEqual({
      ok: true,
      message:
        "Check passed: the ElevenLabs key works, set up is done and the voice address is set. The fast-model key was found.",
    });
    expect((await health()).detail?.["fast-model key"]).toBe("found");
    expect((await env.control.status(env.host.space)).fastModel).toBe("found");
  });

  it("passes with a fast-model key granted to some agents only, and says so", async () => {
    const fastModel = { ...createFakeFastModel(), ready: () => Promise.resolve({ ok: true as const, someAgentsOnly: true }) };
    env = await setup({ over: { fastModel } });
    await env.action("setUp");
    expect(await env.action("check")).toEqual({
      ok: true,
      message:
        "Check passed: the ElevenLabs key works, set up is done and the voice address is set. The fast-model key was found for some agents only: calls work with agents that may use it.",
    });
    expect((await health()).detail?.["fast-model key"]).toBe("found for some agents only");
    expect((await env.control.status(env.host.space)).fastModel).toBe("some_agents");
    expect(await locks()).toEqual({});
  });

  it("reads the host's FastModel when no other is given", async () => {
    env = await setup();
    const provided = env.host.kernel.services.provide(FastModel, createFakeFastModel({ ready: "none" }));
    try {
      expect((await health()).detail?.["fast-model key"]).toBe("not found");
    } finally {
      await provided.dispose();
    }
    expect((await health()).detail?.["fast-model key"]).toBe("not checked yet");
  });
});

describe('the lock on "Calls on"', () => {
  it("opens only once a check passed, and closes again when one fails", async () => {
    env = await setup();
    const { kernel, space } = env.host;
    expect(await locks()).toEqual({ calls: "Press Check first: calls can be switched on once a check passes." });
    await expect(kernel.reconfigure(space.id, "elevenlabs", { calls: true })).rejects.toThrow();
    expect((await env.control.status(space)).callsOn).toBe(false);

    await env.action("setUp");
    expect((await env.action("check")).ok).toBe(true);
    expect(await locks()).toEqual({});
    await kernel.reconfigure(space.id, "elevenlabs", { calls: true, defaultVoice: "voice_rachel" });
    expect(await env.control.status(space)).toMatchObject({ callsOn: true, callsLockedBecause: null });

    env.fake.revoke(env.apiKey);
    expect((await env.action("check")).ok).toBe(false);
    expect(await locks()).toEqual({ calls: "The last check failed. Fix what it says, then press Check." });
    // The kernel switched the stored "on" off after the failed check.
    const stored = env.host.store.rows.get(space.id)!.find((r) => r.pluginId === "elevenlabs")!;
    expect(stored.config.calls).not.toBe(true);
    expect((await env.control.status(space)).callsOn).toBe(false);
  });

  it("stays closed without a voice address, whatever the last check said", async () => {
    env = await setup({ over: { voiceUrl: null } });
    expect(await locks()).toEqual({
      calls: "The voice address is not set. Set POLVO_VOICE_URL, restart Polvo, then press Check.",
    });
  });
});
