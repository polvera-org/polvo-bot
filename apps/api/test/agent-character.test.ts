// An agent's character style, look and voice (voice calls plan, section 9): null on an agent made
// without them (the default style, the look from the seed, the plugin's default voice), stored on
// create, changed by a patch that names them and kept by one that does not.
import { POLVO_AVATAR_SEED, agentSchema, normalizeAvatarSeed } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("agent character and voice", () => {
  let w: World;
  let cookie: string;
  let space: string;

  beforeAll(async () => {
    w = await startWorld();
    ({ cookie, spaceId: space } = await w.setup());
  });
  afterAll(async () => {
    await w?.close();
  });

  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const none = { characterStyle: null, characterLook: null, voiceId: null };
  const look = { hue: 210, eyes: "round" };

  it("draws the space's first agent made without a seed as Polvo", async () => {
    expect((await call("GET", "/api/agents")).json<{ items: unknown[] }>().items).toEqual([]);
    const r = await call("POST", "/api/agents", { name: "First", job: "Any", harness: "fake" });
    expect(r.statusCode).toBe(201);
    expect(agentSchema.parse(r.json()).avatarSeed).toBe(POLVO_AVATAR_SEED);
  });

  it("is null on an agent made without them", async () => {
    const r = await call("POST", "/api/agents", { name: "Plain", job: "Any", harness: "fake" });
    expect(r.statusCode).toBe(201);
    const made = agentSchema.parse(r.json());
    expect(made).toMatchObject(none);
    expect(agentSchema.parse((await call("GET", `/api/agents/${made.id}`)).json())).toMatchObject(none);
  });

  it("is stored on create, changed by a patch that names it, kept by one that does not", async () => {
    const r = await call("POST", "/api/agents", {
      name: "Talker",
      job: "Talks",
      harness: "fake",
      characterStyle: "dither",
      characterLook: look,
      voiceId: "voice-1",
    });
    expect(r.statusCode).toBe(201);
    const id = agentSchema.parse(r.json()).id;
    const read = async () => agentSchema.parse((await call("GET", `/api/agents/${id}`)).json());
    expect(await read()).toMatchObject({ characterStyle: "dither", characterLook: look, voiceId: "voice-1" });

    const p = await call("PATCH", `/api/agents/${id}`, { job: "Talks more" });
    expect(p.statusCode).toBe(200);
    expect(await read()).toMatchObject({ job: "Talks more", characterStyle: "dither", voiceId: "voice-1" });

    const v = await call("PATCH", `/api/agents/${id}`, { voiceId: "voice-2", characterLook: null });
    expect(v.statusCode).toBe(200);
    expect(agentSchema.parse(v.json())).toMatchObject({ characterStyle: "dither", characterLook: null, voiceId: "voice-2" });

    const c = await call("PATCH", `/api/agents/${id}`, { characterStyle: null, voiceId: null });
    expect(c.statusCode).toBe(200);
    expect(await read()).toMatchObject(none);
  });

  it("seeds the look at random (Polvo for the first agent), normalises a typed seed, keeps it on rename", async () => {
    // a later agent made without a seed gets a random one, not its slug
    const r = await call("POST", "/api/agents", {
      name: "Night Owl",
      job: "Watches the logs",
      harness: "fake",
    });
    expect(r.statusCode).toBe(201);
    const made = agentSchema.parse(r.json());
    expect(made.avatarSeed).toMatch(/^[a-z0-9]{8}$/);
    expect(made.avatarSeed).not.toBe(made.slug);
    expect(normalizeAvatarSeed(made.avatarSeed!)).toBe(made.avatarSeed);
    const again = agentSchema.parse(
      (
        await call("POST", "/api/agents", { name: "Night Owl", job: "Twin", harness: "fake" })
      ).json(),
    );
    expect(again.avatarSeed).not.toBe(made.avatarSeed);
    const patch = async (body: unknown) => {
      const p = await call("PATCH", `/api/agents/${made.id}`, body);
      expect(p.statusCode).toBe(200);
      return agentSchema.parse(p.json());
    };
    // renaming does not change the look
    expect((await patch({ name: "Day Lark" })).avatarSeed).toBe(made.avatarSeed);
    // saved normalised, so "Polvo" and "polvo" are one character
    expect((await patch({ avatarSeed: "  Polvo " })).avatarSeed).toBe("polvo");
    // blank is saved as none, and drawn from the slug
    expect((await patch({ avatarSeed: "" })).avatarSeed).toBe(made.slug);
    for (const avatarSeed of ["!!!", "x".repeat(101), 7]) {
      const bad = await call("PATCH", `/api/agents/${made.id}`, { avatarSeed });
      expect(bad.statusCode, String(avatarSeed)).toBe(400);
    }
  });

  it("refuses a look that is not an object and a blank style", async () => {
    for (const body of [{ characterLook: "round" }, { characterLook: [1, 2] }, { characterStyle: "  " }]) {
      const r = await call("POST", "/api/agents", { name: "Bad", job: "Any", harness: "fake", ...body });
      expect(r.statusCode).toBe(400);
    }
  });
});
