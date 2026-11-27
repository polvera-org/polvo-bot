// The dictation contract (`modules/calls/dictation.routes.ts`, issue #64), live: the composed
// server with the real Voice calls plugin pointed at the fake ElevenLabs
// (`@polvo/plugin-elevenlabs/testing`, through POLVO_ELEVENLABS_API_BASE), driven by the web app's
// own client (`apps/web/src/api/calls.ts` and, to switch the plugin and save its key,
// `plugins.ts`). Every answer is parsed with the shared schemas. No test reaches ElevenLabs.
import { Readable, Writable } from "node:stream";

import { createFakeElevenLabs, type FakeElevenLabs } from "@polvo/plugin-elevenlabs/testing";
import {
  MAX_DICTATION_BYTES,
  dictationRefusalSchema,
  dictationResultSchema,
  voiceAvailabilitySchema,
} from "@polvo/shared";
import type { PluginPatchInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { DICTATION_RATE_LIMIT } from "../../src/modules/calls/dictation.routes.js";
import { ORIGIN, SKIP_MESSAGE, dbReachable } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface CallsClient {
  getDictationStatus(): Promise<unknown>;
  transcribeRecording(audio: Blob): Promise<string>;
  dictationRefusalOf(err: unknown): string | null;
}
interface PluginsClient {
  updatePlugin(id: string, body: PluginPatchInput): Promise<unknown>;
}

const errorBody = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }) });
const status = (v: unknown) => voiceAvailabilitySchema.parse(v);
const recording = (type = "audio/webm;codecs=opus", bytes = 2048) => new Blob([new Uint8Array(bytes).fill(7)], { type });

describe.skipIf(!reachable)("dictation contract (web client against the composed server, fake ElevenLabs)", () => {
  let fake: FakeElevenLabs;
  let m: Manage;
  let web: CallsClient;
  let plugins: PluginsClient;
  let apiKey = "";
  const logLines: string[] = [];
  /** Every answer body this file saw, to look for the key in. */
  const answers: string[] = [];

  /** `POST /api/dictation` through the browser's fetch (the owner's cookie), as it is answered. */
  const post = async (body: Blob | Uint8Array | null, headers: Record<string, string>) => {
    const res = await fetch("/api/dictation", {
      method: "POST",
      headers: { "x-space-id": m.spaceId, ...headers },
      ...(body === null ? {} : { body }),
    });
    const text = await res.text();
    answers.push(text);
    return { status: res.status, headers: res.headers, json: (text ? JSON.parse(text) : null) as unknown };
  };

  beforeAll(async () => {
    fake = await createFakeElevenLabs();
    apiKey = fake.addKey();
    const logs = new Writable({
      write(chunk: Buffer, _enc, done) {
        logLines.push(chunk.toString("utf8"));
        done();
      },
    });
    m = await startManage({
      mode: "fake",
      env: { POLVO_ELEVENLABS_API_BASE: fake.apiBase, POLVO_LOG_LEVEL: "debug" },
      logDestination: logs,
    });
    web = await m.web<CallsClient>("api/calls.ts");
    plugins = await m.web<PluginsClient>("api/plugins.ts");
  });
  afterAll(async () => {
    await m?.stop();
    await fake?.close();
  });

  it("GET: off while the Voice calls plugin is off, and a recording is refused before it is read", async () => {
    expect(status(await web.getDictationStatus())).toEqual({ available: false, reason: "off", calls: false });
    const err = await refusal(web.transcribeRecording(recording()));
    expect(err.status).toBe(409);
    expect(err.code).toBe("conflict");
    expect(dictationRefusalSchema.parse(err.details)).toEqual({ reason: "off" });
    expect(web.dictationRefusalOf(err)).toBe("off");
    expect(err.message).toMatch(/Voice calls plugin/);
    expect(fake.calls("POST", "/v1/speech-to-text")).toEqual([]);
  });

  it("on without a key: no_api_key, said the same way at upload", async () => {
    await plugins.updatePlugin("elevenlabs", { enabled: true });
    expect(status(await web.getDictationStatus())).toEqual({ available: false, reason: "no_api_key", calls: false });
    const err = await refusal(web.transcribeRecording(recording()));
    expect(err.status).toBe(409);
    expect(web.dictationRefusalOf(err)).toBe("no_api_key");
    expect(err.message).toMatch(/ElevenLabs API key/);
    expect(fake.calls("POST", "/v1/speech-to-text")).toEqual([]);
  });

  it("with a key: available, and a recording comes back as its words, trimmed", async () => {
    await plugins.updatePlugin("elevenlabs", { secrets: { apiKey } });
    expect(status(await web.getDictationStatus())).toEqual({ available: true, calls: false });
    fake.transcript = "  Book the room for Friday.  ";
    const audio = recording("audio/webm;codecs=opus", 4096);
    expect(await web.transcribeRecording(audio)).toBe("Book the room for Friday.");

    const sent = fake.calls("POST", "/v1/speech-to-text").at(-1)!;
    expect(sent.keyOk).toBe(true);
    // The plugin's model; no language: ElevenLabs finds it.
    expect(sent.body).toEqual({ model_id: "scribe_v2", file: { type: "audio/webm", size: 4096 } });
  });

  it("takes what each browser records (WebM, Ogg, MP4) and answers the shared shape", async () => {
    fake.transcript = "hello";
    for (const type of ["audio/ogg;codecs=opus", "audio/mp4", "audio/webm"]) {
      const res = await post(recording(type, 512), { "content-type": type });
      expect(res.status).toBe(200);
      expect(dictationResultSchema.parse(res.json)).toEqual({ text: "hello" });
      expect(fake.calls("POST", "/v1/speech-to-text").at(-1)!.body).toMatchObject({ file: { type: type.split(";")[0], size: 512 } });
    }
  });

  it("refuses another type (415), no type, and an empty recording (400), before ElevenLabs", async () => {
    const before = fake.calls("POST", "/v1/speech-to-text").length;
    const wav = await refusal(web.transcribeRecording(recording("audio/wav")));
    expect(wav.status).toBe(415);
    expect(wav.code).toBe("validation_error");
    expect(wav.message).toBe("Send the recording as WebM, Ogg or MP4 audio.");
    expect((await refusal(web.transcribeRecording(recording("")))).status).toBe(415);
    const empty = await post(new Uint8Array(0), { "content-type": "audio/webm" });
    expect(empty.status).toBe(400);
    expect(errorBody.parse(empty.json).error.message).toBe("The recording is empty. Record again.");
    expect(fake.calls("POST", "/v1/speech-to-text").length).toBe(before);
  });

  it("refuses a recording over 10 MB with 413, by its length and when it streams past the cap", async () => {
    const before = fake.calls("POST", "/v1/speech-to-text").length;
    // Injected, so a 413 sent before the upload ends cannot cut a real socket under the client.
    const inject = (payload: Buffer | Readable) =>
      m.composed.app.inject({
        method: "POST",
        url: "/api/dictation",
        headers: { host: "127.0.0.1", origin: ORIGIN, cookie: m.c.cookie, "x-space-id": m.spaceId, "content-type": "audio/webm" },
        payload,
      });
    const tooLarge = { code: "validation_error", message: "That recording is larger than 10 MB. Record a shorter one." };
    // With its length: refused from the header.
    const big = await inject(Buffer.alloc(MAX_DICTATION_BYTES + 1));
    expect(big.statusCode).toBe(413);
    expect(errorBody.parse(big.json()).error).toMatchObject(tooLarge);
    // No length: the parser cuts it at the cap.
    const streamed = await inject(Readable.from([Buffer.alloc(MAX_DICTATION_BYTES), Buffer.alloc(1024)]));
    expect(streamed.statusCode).toBe(413);
    expect(errorBody.parse(streamed.json()).error).toMatchObject(tooLarge);
    // Exactly the cap is taken.
    fake.transcript = "long";
    const full = await inject(Buffer.alloc(MAX_DICTATION_BYTES, 1));
    expect(full.statusCode).toBe(200);
    expect(dictationResultSchema.parse(full.json())).toEqual({ text: "long" });
    expect(fake.calls("POST", "/v1/speech-to-text").length).toBe(before + 1);
  });

  it("ElevenLabs failing is a 502 in plain words, and its reason (with the key in it) reaches no answer or log", async () => {
    fake.failNext("POST", "/v1/speech-to-text", 500, `upstream broke for ${apiKey}`);
    const broke = await refusal(web.transcribeRecording(recording()));
    expect(broke.status).toBe(502);
    expect(broke.code).toBe("upstream_error");
    expect(broke.message).toBe("ElevenLabs could not write out the recording. Try again.");

    fake.failNext("POST", "/v1/speech-to-text", 401, "Invalid API key");
    const refused = await refusal(web.transcribeRecording(recording()));
    expect(refused.status).toBe(502);
    expect(refused.message).toBe("ElevenLabs refused the API key. Check it in the Voice calls plugin's settings.");
    expect(JSON.stringify([broke, refused, broke.details, refused.details])).not.toContain(apiKey);
    expect(logLines.join("")).toContain("ElevenLabs had an error");
  });

  it("refuses without a session (401) and asks ElevenLabs nothing", async () => {
    const before = fake.calls("POST", "/v1/speech-to-text").length;
    // An absolute URL passes the test's cookie jar by: a request from a browser that is not signed in.
    const res = await fetch(new URL("/api/dictation", m.api), {
      method: "POST",
      headers: { origin: ORIGIN, "x-space-id": m.spaceId, "content-type": "audio/webm" },
      body: recording("audio/webm"),
    });
    expect(res.status).toBe(401);
    expect(errorBody.parse(await res.json()).error.code).toBe("unauthenticated");
    const get = await fetch(new URL("/api/dictation", m.api), { headers: { "x-space-id": m.spaceId } });
    expect(get.status).toBe(401);
    expect(fake.calls("POST", "/v1/speech-to-text").length).toBe(before);
  });

  it("off again: refused with the reason, and nothing more is sent to ElevenLabs", async () => {
    await plugins.updatePlugin("elevenlabs", { enabled: false });
    expect(status(await web.getDictationStatus())).toEqual({ available: false, reason: "off", calls: false });
    const before = fake.calls("POST", "/v1/speech-to-text").length;
    const off = await post(recording(), { "content-type": "audio/webm" });
    expect(off.status).toBe(409);
    expect(dictationRefusalSchema.parse(errorBody.parse(off.json).error.details)).toEqual({ reason: "off" });
    expect(fake.calls("POST", "/v1/speech-to-text").length).toBe(before);
  });

  it("never puts the ElevenLabs key or the audio in an answer or a log line", () => {
    const logs = logLines.join("");
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain(apiKey);
    expect(answers.join("")).not.toContain(apiKey);
    // The fake records whether the key matched, never the key.
    expect(JSON.stringify(fake.requests)).not.toContain(apiKey);
  });

  // Last: it spends the account's recordings for the minute.
  it(`limits an account to ${DICTATION_RATE_LIMIT} recordings a minute (429), counted before the body is read`, async () => {
    let limited: Awaited<ReturnType<typeof post>> | null = null;
    for (let i = 0; i <= DICTATION_RATE_LIMIT && !limited; i++) {
      const res = await post(null, { "content-type": "text/plain" });
      if (res.status === 429) limited = res;
      else expect(res.status).toBe(415);
    }
    expect(limited).not.toBeNull();
    expect(errorBody.parse(limited!.json).error.code).toBe("rate_limited");
    expect(Number(limited!.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
