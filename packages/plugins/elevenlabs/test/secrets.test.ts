// The ElevenLabs API key never reaches a log line, an error, a button's answer or `ctx.data`; the
// voice key reaches only ElevenLabs.
import { afterEach, describe, expect, it } from "vitest";

import { isElevenLabsError } from "../src/index.js";
import { logText, setup, type Env } from "./support.js";

let env: Env;
afterEach(() => env.close());

describe("secrets", () => {
  it("the API key is in no log, error, answer or stored value, even when ElevenLabs echoes it", async () => {
    env = await setup();
    const answers: string[] = [];
    const errors: unknown[] = [];
    const press = async (id: string) => answers.push((await env.action(id)).message);
    const attempt = (p: Promise<unknown>) => p.catch((err: unknown) => void errors.push(err));
    const echo = `Key ${env.apiKey} is not allowed here`;

    env.fake.failNext("POST", "/v1/convai/secrets", 422, echo);
    await press("setUp");
    await press("setUp");
    env.fake.failNext("PATCH", "/v1/convai/secrets", 500, echo);
    await press("regenerate");
    await press("regenerate");
    env.fake.failNext("POST", "/v1/convai/agents/create", 422, echo);
    await attempt(env.control.ensureAgent(env.host.space, "agent-1"));
    await attempt(env.control.ensureAgent(env.host.space, "agent-1"));
    env.fake.failNext("GET", "/v1/convai/conversation/token", 429, echo);
    await attempt(env.control.conversationToken(env.host.space, "agent-1"));
    env.fake.failNext("GET", "/v1/convai/agents", 403, echo);
    await press("check");
    env.fake.revoke(env.apiKey);
    await press("check");
    await attempt(env.control.voices(env.host.space));
    await attempt(env.control.removeAgent(env.host.space, "agent-1"));
    answers.push((await env.host.kernel.health(env.host.space.id, "elevenlabs")).message);

    expect(errors.length).toBeGreaterThanOrEqual(3);
    expect(answers.some((a) => a.includes("[key]"))).toBe(true);
    const thrown = errors.map((e) => (isElevenLabsError(e) ? `${e.message} ${JSON.stringify(e.details)}` : String(e)));
    const voiceKey = env.voiceKey();
    for (const text of [...answers, ...thrown, logText(env.host), JSON.stringify(env.data()), JSON.stringify(env.host.fakes.audit.rows)]) {
      expect(text).not.toContain(env.apiKey);
      expect(text).not.toContain(voiceKey);
    }
  });
});
