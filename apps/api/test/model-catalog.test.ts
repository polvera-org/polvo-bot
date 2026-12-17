// The model list route (#766), through the app: one list per provider, and the stored key of a
// list that needs it used on the server only. How each list is read: model-catalog-sources.test.ts.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { crabagentPlugin } from "@polvo/plugin-crabagent";
import { piPlugin } from "@polvo/plugin-pi";

import { dbReachable, startWorld, type World } from "./support/world.js";

const KEY = `sk-test-catalog-${"k".repeat(32)}`;

describe.skipIf(!(await dbReachable()))("the model list route", () => {
  let world: World;
  let auth: { cookie: string; space: string };
  const read = (plugin: string, provider: string) =>
    world.call("GET", `/api/plugins/${plugin}/model-catalog/${provider}`, auth);

  beforeAll(async () => {
    world = await startWorld({ plugins: [crabagentPlugin, piPlugin] });
    const { cookie, spaceId } = await world.setup();
    auth = { cookie, space: spaceId };
  });

  afterAll(async () => {
    await world?.close();
  });

  it("returns an empty list on failure and later shares a priced result across readers", async () => {
    const clock = vi.spyOn(Date, "now");
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(() => Promise.resolve(Response.json({
        data: [
          { id: "vendor/model", name: "Vendor Model", pricing: { prompt: "0.000000125", completion: "0.000002" } },
          { id: "vendor/unknown", name: "Unknown Price", pricing: { prompt: "-1", completion: "0" } },
          { id: "bad id", name: "Invalid" },
        ],
      })));
    try {
      const failed = await read("pi", "openrouter");
      expect(failed.statusCode).toBe(200);
      expect(failed.json()).toEqual({ available: false, items: [] });
      expect((await read("crabagent", "openrouter")).json()).toEqual({ available: false, items: [] });
      expect(fetcher).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(Date.now() + 60_000);
      const results = await Promise.all([read("pi", "openrouter"), read("crabagent", "openrouter")]);
      for (const response of results) {
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
          available: true,
          items: [
            { id: "vendor/model", name: "Vendor Model", price: { inputMicrousdPerMTok: 125000, outputMicrousdPerMTok: 2000000 } },
            { id: "vendor/unknown", name: "Unknown Price" },
          ],
        });
      }
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(fetcher).toHaveBeenLastCalledWith("https://openrouter.ai/api/v1/models", expect.objectContaining({ redirect: "error" }));
    } finally {
      clock.mockRestore();
      fetcher.mockRestore();
    }
  });

  it("OpenAI's list is read with the plugin's stored OpenAI key, which never reaches the response", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(Response.json({ data: [{ id: "gpt-6.2-sol", object: "model" }] })),
    );
    try {
      // No key stored: no list, and no request.
      expect((await read("crabagent", "openai")).json()).toEqual({ available: false, items: [] });
      expect(fetcher).not.toHaveBeenCalled();
      const saved = await world.call("PATCH", "/api/plugins/crabagent", { ...auth, body: { secrets: { apiKey_openai: KEY } } });
      expect(saved.statusCode).toBe(200);
      const listed = await read("crabagent", "openai");
      expect(listed.statusCode).toBe(200);
      expect(listed.json()).toEqual({ available: true, items: [{ id: "gpt-6.2-sol", name: "gpt-6.2-sol" }] });
      expect(listed.body).not.toContain(KEY);
      expect(fetcher).toHaveBeenCalledWith(
        "https://api.openai.com/v1/models",
        expect.objectContaining({ redirect: "error", headers: { authorization: `Bearer ${KEY}` } }),
      );
    } finally {
      fetcher.mockRestore();
    }
  });

  it("a public list never reads the plugin's stored keys", async () => {
    const listed = vi.spyOn(world.credentials, "list");
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(Response.json({ data: [{ id: "subq-savant-1.4" }] })),
    );
    try {
      expect((await read("crabagent", "subq")).statusCode).toBe(200);
      expect(listed).not.toHaveBeenCalled();
    } finally {
      listed.mockRestore();
      fetcher.mockRestore();
    }
  });

  it("a provider with no list, or a plugin that does not exist, is refused", async () => {
    expect((await read("crabagent", "anthropic")).statusCode).toBe(400);
    expect((await read("crabagent", "openai-compatible")).statusCode).toBe(400);
    expect((await read("no-such-plugin", "openrouter")).statusCode).toBe(404);
  });
});
