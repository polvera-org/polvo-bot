// @vitest-environment node
// The forms server contract: step 1 starts a submission, later steps go to its token's address.
import { describe, expect, it, vi } from "vitest";

import { FormsError, createClient, type StepPayload } from "../src/waitlist/client";

const first: StepPayload = {
  slug: "waitlist",
  step: 1,
  answers: { email: "you@example.com" },
  hidden: { utm_source: "hn", utm_campaign: null, cta_section: "hero" },
  honeypot: { name: "_gotcha", value: "" },
};

function reply(status: number, body: unknown) {
  return vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
}

const sent = (fetcher: ReturnType<typeof reply>) => {
  const [url, init] = fetcher.mock.calls[0]!;
  return { url, method: init?.method, body: JSON.parse(init?.body as string) as unknown };
};

describe("forms client", () => {
  it("starts a submission with the email, what was captured and an empty honeypot", async () => {
    const fetcher = reply(201, { ok: true, token: "t-1", nextStep: 2 });
    const save = createClient("https://forms.example", fetcher);
    await expect(save(first, null)).resolves.toBe("t-1");
    expect(sent(fetcher)).toEqual({
      url: "https://forms.example/f/waitlist",
      method: "POST",
      body: { email: "you@example.com", utm_source: "hn", cta_section: "hero", _gotcha: "" },
    });
  });

  it("sends a later step to the token's address with _step, arrays as arrays, skips left out", async () => {
    const fetcher = reply(201, { ok: true, token: "t-2", nextStep: 4 });
    const save = createClient("https://forms.example", fetcher);
    const step3 = { ...first, step: 3, answers: { agents_used: ["codex", "cursor"], ai_spend: null } };
    await expect(save(step3, "t-1")).resolves.toBe("t-2");
    expect(sent(fetcher)).toEqual({
      url: "https://forms.example/f/waitlist/s/t-1",
      method: "POST",
      body: { _step: 3, agents_used: ["codex", "cursor"] },
    });
  });

  it("keeps the token after the last step, where the server sends none", async () => {
    const save = createClient("x", reply(201, { ok: true, completed: true }));
    await expect(save({ ...first, step: 6, answers: { terms: true } }, "t-1")).resolves.toBe("t-1");
  });

  it("fails with the status on a refusal, and on a lost connection", async () => {
    for (const status of [403, 409, 410, 429]) {
      const error = await createClient("x", reply(status, { ok: false }))(first, null).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(FormsError);
      expect((error as FormsError).status).toBe(status);
    }
    const joined = await createClient(
      "x",
      reply(409, { ok: false, code: "already_joined", error: "already on the list" }),
    )(first, null).catch((e: unknown) => e);
    expect(joined).toMatchObject({ status: 409, code: "already_joined" });
    const offline = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("offline")));
    await expect(createClient("x", offline)(first, null)).rejects.toThrow("network");
    await expect(createClient("x", reply(201, {}))(first, null)).rejects.toThrow("no token");
  });

  it("gives up on a server that never answers, so the visitor can try again", async () => {
    /* holds the request open until the client's own signal drops it */
    const stalled = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (signal) signal.addEventListener("abort", () => reject(signal.reason as Error));
          else reject(new Error("no signal"));
        }),
    );
    const error = await createClient("x", stalled, 10)(first, null).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FormsError);
    expect((error as FormsError).message).toBe("timeout");
    expect((error as FormsError).status).toBeUndefined();
    expect(stalled.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
  });
});
