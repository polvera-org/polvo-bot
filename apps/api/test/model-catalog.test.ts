import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { dbReachable, startWorld, type World } from "./support/world.js";

describe.skipIf(!(await dbReachable()))("the OpenRouter catalog route", () => {
  let world: World;
  let auth: { cookie: string; space: string };
  const read = () => world.call("GET", "/api/model-catalog/openrouter", auth);

  beforeAll(async () => {
    world = await startWorld();
    const { cookie, spaceId } = await world.setup();
    auth = { cookie, space: spaceId };
  });

  afterAll(async () => {
    await world?.close();
  });

  it("returns an empty catalog on failure and later shares a priced result across readers", async () => {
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
      const failed = await read();
      expect(failed.statusCode).toBe(200);
      expect(failed.json()).toEqual({ available: false, items: [] });
      expect((await read()).json()).toEqual({ available: false, items: [] });
      expect(fetcher).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(Date.now() + 60_000);
      const results = await Promise.all([read(), read()]);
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
});
