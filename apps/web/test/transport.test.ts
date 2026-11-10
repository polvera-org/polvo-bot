import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, isMockTransport, request } from "../src/api";
import { configureMockServer } from "../src/mock";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

afterEach(() => setActiveSpaceId(null));

describe("request() transport switch", () => {
  it("goes to the network when VITE_MOCK is off", async () => {
    vi.stubEnv("VITE_MOCK", "0");
    const fetchSpy = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchSpy);
    setActiveSpaceId("space-x");

    expect(isMockTransport()).toBe(false);
    await expect(request("/things", { query: { a: 1, b: undefined } })).resolves.toEqual({ ok: 1 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/things?a=1");
    expect((init.headers as Record<string, string>)["x-space-id"]).toBe("space-x");
  });

  it("omits x-space-id for host-level calls", async () => {
    vi.stubEnv("VITE_MOCK", "0");
    const fetchSpy = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal("fetch", fetchSpy);
    setActiveSpaceId("space-x");
    await request("/me", { space: false });
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["x-space-id"]).toBeUndefined();
  });

  it("maps error bodies and network failures to ApiError", async () => {
    vi.stubEnv("VITE_MOCK", "0");
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { code: "conflict", message: "Busy" } }), {
            status: 409,
          }),
        ),
      ),
    );
    await expect(request("/x")).rejects.toMatchObject({
      status: 409,
      code: "conflict",
      message: "Busy",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("offline"))),
    );
    const err = await request("/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: "network_error" });
  });

  it("goes to the in-browser mock when VITE_MOCK=1, never the network", async () => {
    const server = startMockServer();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(isMockTransport()).toBe(true);

    const spaces = await request<{ items: { id: string }[] }>("/spaces", { space: false });
    expect(spaces.items.length).toBeGreaterThan(0);
    setActiveSpaceId(spaces.items[0]!.id);
    const agents = await request<{ items: unknown[] }>("/agents");
    expect(agents.items.length).toBeGreaterThan(0);
    await expect(request("/no-such-thing")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    server.dispose();
  });

  it("mock refuses space-scoped calls without a space", async () => {
    startMockServer();
    await expect(request("/agents")).rejects.toMatchObject({ code: "space_forbidden" });
    configureMockServer({ storage: null, latency: [0, 0], pace: 0 });
  });
});
