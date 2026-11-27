// The client on its own: what it makes of ElevenLabs' errors.
import { describe, expect, it } from "vitest";

import { createElevenLabsApi, isElevenLabsError } from "../src/index.js";

const answering = (status: number, body: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe("the ElevenLabs client", () => {
  it("scrubs a voice key and the API key out of an ElevenLabs reason", async () => {
    const apiKey = "sk_test_scrubbing_000000";
    const fetchStub = answering(422, { detail: { message: `bad value pvk_0123456789abcdef_${"a".repeat(43)} for ${apiKey}` } });
    const api = createElevenLabsApi({ apiBase: "http://127.0.0.1:9", apiKey, fetch: fetchStub });
    const err = await api.createSecret({ name: "n", value: "v" }).catch((e: unknown) => e);
    expect(isElevenLabsError(err, "upstream")).toBe(true);
    expect((err as Error).message).toBe("ElevenLabs refused the request: bad value [voice key] for [key].");
  });

  it("says what a status means when ElevenLabs gives no reason, and keeps the status", async () => {
    const api = createElevenLabsApi({ apiBase: "http://127.0.0.1:9", apiKey: "sk_x", fetch: answering(503, "down") });
    const err = await api.checkKey().catch((e: unknown) => e);
    expect(isElevenLabsError(err, "upstream")).toBe(true);
    expect((err as Error).message).toBe("ElevenLabs had an error.");
    expect((err as { details: unknown }).details).toEqual({ status: 503, method: "GET", path: "/v1/convai/agents?page_size=1" });
  });

  it("calls an answer of the wrong shape a network problem, and an unreachable host too", async () => {
    const odd = createElevenLabsApi({ apiBase: "http://127.0.0.1:9", apiKey: "sk_x", fetch: answering(200, { nope: 1 }) });
    expect(isElevenLabsError(await odd.createAgent({}).catch((e: unknown) => e), "network")).toBe(true);
    const down = createElevenLabsApi({
      apiBase: "http://127.0.0.1:9",
      apiKey: "sk_x",
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    });
    const err = await down.checkKey().catch((e: unknown) => e);
    expect(isElevenLabsError(err, "network")).toBe(true);
    expect((err as Error).message).toBe("ElevenLabs could not be reached. Try again in a minute.");
  });
});
