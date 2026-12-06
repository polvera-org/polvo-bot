// @vitest-environment node
// The forms server contract: one POST per step, the token carried from the first to the rest.
import { describe, expect, it, vi } from "vitest";

import { FormsError, createClient, type StepPayload } from "../src/waitlist/client";

const payload: StepPayload = {
  form: "polvo-waitlist",
  version: 1,
  step: 1,
  answers: { email: "you@example.com" },
  hidden: { last_step: "1" },
};

function reply(status: number, body: unknown) {
  return vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
}

describe("forms client", () => {
  it("starts a submission without a token and returns the one the server gives", async () => {
    const fetcher = reply(201, { token: "t-1" });
    const save = createClient("https://forms.example", fetcher);
    await expect(save(payload, null)).resolves.toBe("t-1");
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://forms.example/f/waitlist");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual(payload);
  });

  it("updates the same submission with the token", async () => {
    const fetcher = reply(200, {});
    const save = createClient("https://forms.example", fetcher);
    await expect(save({ ...payload, step: 2 }, "t-1")).resolves.toBe("t-1");
    expect(JSON.parse(fetcher.mock.calls[0]![1]?.body as string)).toMatchObject({
      step: 2,
      token: "t-1",
    });
  });

  it("fails on a refused request, a lost connection, or a first step without a token", async () => {
    await expect(createClient("x", reply(429, {}))(payload, null)).rejects.toBeInstanceOf(
      FormsError,
    );
    const offline = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("offline")));
    await expect(createClient("x", offline)(payload, null)).rejects.toThrow("network");
    await expect(createClient("x", reply(200, {}))(payload, null)).rejects.toThrow("no token");
  });
});
