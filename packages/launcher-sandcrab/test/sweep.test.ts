// A sweep while the Sandcrab server restarts (down, or answering SHUTTING_DOWN for a few seconds)
// waits for the client to reconnect and asks again, within a bound; past it, it rejects, and the
// uid counts as not clear. A fake SDK client.
import type { SandcrabClient } from "@sandcrab/sdk";
import { describe, expect, it } from "vitest";

import { createLocalLauncher, runIdentity } from "@polvo/kernel/harness";

import { createSandcrabLauncher } from "../src/index.js";

const AS = runIdentity({ uid: 61001, gid: 61001 });

const refusal = (code: string) => Object.assign(new Error(`sandcrab: ${code}`), { code });

/**
 * A client whose `destroyByLabel` answers each of `answers` in turn (an error is a rejection), the
 * last one from then on. `reconnect` emits the SDK's `connect`.
 */
function fakeClient(answers: (Error | { empty: boolean })[]) {
  const listeners: Record<string, (() => void)[]> = {};
  let asked = 0;
  const client = {
    on(event: string, fn: () => void) {
      (listeners[event] ??= []).push(fn);
      return client;
    },
    destroyByLabel() {
      const a = answers[Math.min(asked, answers.length - 1)]!;
      asked++;
      if (a instanceof Error) return Promise.reject(a);
      return Promise.resolve({ matched: 0, destroyed: 0, remaining: [], empty: a.empty });
    },
    capabilitiesSnapshot: () => ({ isolation: { ok: true, reason: null } }),
  } as unknown as SandcrabClient;
  return {
    client,
    reconnect: () => (listeners.connect ?? []).forEach((fn) => fn()),
    asked: () => asked,
  };
}

const launcherOf = (client: SandcrabClient, reconnectWaitMs: number) =>
  createSandcrabLauncher({
    client,
    local: createLocalLauncher(),
    template: "polvo",
    owner: "test",
    mountRoots: [],
    sandboxUser: "runAs",
    reconnectWaitMs,
  });

const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a sweep while the server restarts", () => {
  it("not connected, then back within the bound: asked again once it is back, and confirmed", async () => {
    const s = fakeClient([refusal("NOT_CONNECTED"), { empty: true }]);
    const swept = launcherOf(s.client, 5000).sweep(AS, { graceMs: 0 });
    await later(30);
    expect(s.asked()).toBe(1); // no retry before the reconnect
    s.reconnect();
    expect(await swept).toBe(true);
    expect(s.asked()).toBe(2);
  });

  it("a stopping server (SHUTTING_DOWN, still connected): waits for the next connect, then confirmed", async () => {
    const s = fakeClient([refusal("SHUTTING_DOWN"), { empty: true }]);
    const swept = launcherOf(s.client, 5000).sweep(AS, { graceMs: 0 });
    await later(30);
    expect(s.asked()).toBe(1);
    s.reconnect();
    expect(await swept).toBe(true);
    expect(s.asked()).toBe(2);
  });

  it("a reconnect that came while the request failed: asked again at once", async () => {
    const s = fakeClient([refusal("CONNECTION_LOST"), { empty: true }]);
    const destroy = s.client.destroyByLabel.bind(s.client);
    (s.client as { destroyByLabel: SandcrabClient["destroyByLabel"] }).destroyByLabel = (labels) => {
      const r = destroy(labels);
      if (s.asked() === 1) s.reconnect();
      return r;
    };
    expect(await launcherOf(s.client, 60_000).sweep(AS, { graceMs: 0 })).toBe(true);
    expect(s.asked()).toBe(2);
  });

  it("still unreachable past the bound: rejects with the server's answer, so the uid is not confirmed", async () => {
    const s = fakeClient([refusal("NOT_CONNECTED")]);
    const started = Date.now();
    await expect(launcherOf(s.client, 50).sweep(AS, { graceMs: 0 })).rejects.toMatchObject({ code: "NOT_CONNECTED" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    expect(s.asked()).toBe(1);
  });

  it("back within the bound but a sandbox is left: not clear", async () => {
    const s = fakeClient([refusal("NOT_CONNECTED"), { empty: false }]);
    const swept = launcherOf(s.client, 5000).sweep(AS, { graceMs: 0 });
    await later(10);
    s.reconnect();
    expect(await swept).toBe(false);
  });

  it("any other refusal rejects at once, without waiting", async () => {
    const s = fakeClient([refusal("INTERNAL"), { empty: true }]);
    const started = Date.now();
    await expect(launcherOf(s.client, 5000).sweep(AS, { graceMs: 0 })).rejects.toMatchObject({ code: "INTERNAL" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(s.asked()).toBe(1);
  });
});
