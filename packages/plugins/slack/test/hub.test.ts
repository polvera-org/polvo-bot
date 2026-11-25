import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSlackApi, type TokenSource } from "../src/api.js";
import { createHub, type Hub, type HubState } from "../src/hub.js";
import { createFakeSlack, type FakeSlack, type FakeSlackApp } from "../src/testing/index.js";

let fake: FakeSlack;
let app: FakeSlackApp;
let hub: Hub | null;
const quiet = { info: () => undefined, warn: () => undefined };
/**
 * fake.waitFor with room for a loaded machine: real sockets and reconnects can take longer than
 * its 3 s default there. The negative checks (nothing reconnects) keep their short sleeps: load
 * only makes those pass more easily.
 */
const waitFor = <T>(fn: () => T | undefined | null | false) => fake.waitFor(fn, 15_000);

beforeEach(async () => {
  fake = await createFakeSlack();
  app = fake.addApp();
  hub = null;
});
afterEach(async () => {
  await hub?.stop();
  await fake.close();
});

function start(over: { token?: () => string } = {}) {
  const api = createSlackApi({ base: fake.apiBase, retries: 0 });
  const token: TokenSource = (fn) => fn(over.token?.() ?? app.appToken);
  const events: Record<string, unknown>[] = [];
  const states: HubState[] = [];
  hub = createHub({
    openUrl: async () => String((await api.call("apps.connections.open", {}, token)).url),
    socket: (url) => new WebSocket(url),
    onEvents: (p) => void events.push(p),
    onState: (s) => void states.push(s),
    log: quiet,
    backoffMs: 20,
    maxBackoffMs: 100,
  });
  hub.start();
  return { events, states, hub };
}

describe("socket hub against the fake Slack", () => {
  it("connects, acknowledges every envelope and hands over the event", async () => {
    const { events, hub } = start();
    await waitFor(() => hub.state().kind === "connected");
    const { envelopeId } = await fake.message(app.id, { user: "U0OWNER", text: "hi" });
    await waitFor(() => fake.acks.includes(envelopeId));
    await waitFor(() => events.length === 1);
    expect((events[0]!.event as { text: string }).text).toBe("hi");
  });

  it("reconnects after the connection drops", async () => {
    const { hub, states } = start();
    await waitFor(() => hub.state().kind === "connected");
    fake.drop(app.id);
    await waitFor(() => states.some((s) => s.kind === "reconnecting"));
    await waitFor(() => fake.opened(app.id) === 2 && hub.state().kind === "connected");
    const { envelopeId } = await fake.message(app.id, { user: "U0OWNER", text: "still there?" });
    await waitFor(() => fake.acks.includes(envelopeId));
  });

  it("reconnects at once on Slack's disconnect hint", async () => {
    const { hub, states } = start();
    await waitFor(() => hub.state().kind === "connected");
    fake.disconnect(app.id, "refresh_requested");
    await waitFor(() => fake.opened(app.id) === 2 && hub.state().kind === "connected");
    const r = states.find((s) => s.kind === "reconnecting");
    expect(r && r.kind === "reconnecting" && r.reason).toBe("disconnect:refresh_requested");
  });

  it("stops on a refused token instead of retrying in a loop", async () => {
    fake.revoke(app.id, "app");
    const { hub } = start();
    await waitFor(() => hub.state().kind === "refused");
    await new Promise((r) => setTimeout(r, 200));
    expect(fake.calls.filter((c) => c.method === "apps.connections.open")).toHaveLength(1);
    expect(hub.state()).toEqual({ kind: "refused", reason: "invalid_auth" });
  });

  it("treats a bot token given as the app token as refused", async () => {
    const { hub } = start({ token: () => app.botToken });
    await waitFor(() => hub.state().kind === "refused");
    expect(hub.state()).toEqual({ kind: "refused", reason: "not_allowed_token_type" });
  });

  it("stops when Slack says socket mode is off", async () => {
    const { hub } = start();
    await waitFor(() => hub.state().kind === "connected");
    fake.disconnect(app.id, "link_disabled");
    await waitFor(() => hub.state().kind === "refused");
    await new Promise((r) => setTimeout(r, 150));
    expect(fake.opened(app.id)).toBe(1);
  });

  it("retries with backoff when Slack is down, then connects", async () => {
    fake.failNext("apps.connections.open", "internal_error", 500);
    fake.failNext("apps.connections.open", "internal_error", 500);
    const { hub, states } = start();
    await waitFor(() => hub.state().kind === "connected");
    const attempts = states
      .filter((s) => s.kind === "reconnecting")
      .map((s) => s.kind === "reconnecting" && s.attempt);
    expect(attempts).toEqual([1, 2]);
  });

  it("stop closes the socket and nothing reconnects", async () => {
    const { hub } = start();
    await waitFor(() => fake.connections(app.id) === 1);
    await hub.stop();
    await waitFor(() => fake.connections(app.id) === 0);
    await new Promise((r) => setTimeout(r, 150));
    expect(fake.opened(app.id)).toBe(1);
    expect(hub.state().kind).toBe("stopped");
  });
});
