// The Web Push contract, live: the web app's push client (`apps/web/src/api/push.ts`) against the
// composed server, each answer parsed with the shared schemas. A fake sender stands in for the
// push services: nothing leaves the machine. Also the one hook: a real (fake-harness) run that asks
// for permission notifies the owner's devices, and its end does too, unless a window is in view.
import { fakeScripts } from "@polvo/kernel/testing";
import { pushDeviceSchema, pushPayloadSchema, pushPrefsSchema, pushStateSchema, pushTestResultSchema } from "@polvo/shared";
import type { PushPayload, PushPrefsPatch, PushSubscribeInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { endpointFingerprint, generateVapidKeys } from "../../src/push/index.js";
import type { PushSender, SendResult } from "../../src/push/index.js";
import { SKIP_MESSAGE, dbReachable, until } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface PushClient {
  getPushState(): Promise<unknown>;
  subscribePush(body: PushSubscribeInput): Promise<unknown>;
  removePushDevice(id: string): Promise<void>;
  unsubscribePush(endpoint: string): Promise<void>;
  updatePushPrefs(patch: PushPrefsPatch): Promise<unknown>;
  sendPushTest(deviceId?: string): Promise<unknown>;
  sendPushPresence(visible: boolean): Promise<void>;
}
interface ChatClient {
  sendThreadMessage(id: string, text: string): Promise<{ run: { id: string } | null }>;
  decideApproval(id: string, decision: "approve" | "deny"): Promise<unknown>;
}

const P256DH = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";
const sub = (endpoint: string): PushSubscribeInput => ({ endpoint, keys: { p256dh: P256DH, auth: AUTH } });

/** Records every send; answers what `answers` says for an endpoint, else "sent". */
function fakeSender() {
  const sent: { endpoint: string; payload: PushPayload; topic?: string | undefined }[] = [];
  const answers = new Map<string, SendResult>();
  const sender: PushSender = {
    send(target, payload, opts) {
      sent.push({ endpoint: target.endpoint, payload: pushPayloadSchema.parse(JSON.parse(payload)), topic: opts.topic });
      return Promise.resolve(answers.get(target.endpoint) ?? { status: "sent" });
    },
  };
  return { sender, sent, answers };
}

describe.skipIf(!reachable)("contract: web push (keys set)", () => {
  let m: Manage;
  let web: PushClient;
  let chat: ChatClient;
  const vapid = generateVapidKeys();
  const fake = fakeSender();
  const PHONE = "https://web.push.apple.com/contract-phone";
  const LAPTOP = "https://fcm.googleapis.com/fcm/send/contract-laptop";

  beforeAll(async () => {
    m = await startManage({
      mode: "fake",
      pushSender: fake.sender,
      env: {
        POLVO_VAPID_PUBLIC_KEY: vapid.publicKey,
        POLVO_VAPID_PRIVATE_KEY: vapid.privateKey,
        POLVO_VAPID_SUBJECT: "mailto:owner@test.invalid",
      },
    });
    web = await m.web<PushClient>("api/push.ts");
    chat = {
      ...(await m.web<Pick<ChatClient, "sendThreadMessage">>("api/threads.ts")),
      ...(await m.web<Pick<ChatClient, "decideApproval">>("api/chat.ts")),
    };
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("starts with push available, the public key, no devices and everything on", async () => {
    expect(pushStateSchema.parse(await web.getPushState())).toEqual({
      available: true,
      publicKey: vapid.publicKey,
      devices: [],
      prefs: { approvals: true, runs: true },
    });
  });

  it("subscribes a device without ever sending the endpoint or keys back", async () => {
    const raw = await web.subscribePush({ ...sub(PHONE), label: "iPhone, Safari" });
    const d = pushDeviceSchema.parse(raw);
    expect(d.label).toBe("iPhone, Safari");
    expect(d.fingerprint).toBe(endpointFingerprint(PHONE));
    expect(JSON.stringify(raw)).not.toContain("contract-phone");
    expect(JSON.stringify(raw)).not.toContain(P256DH);
    // The same endpoint again is the same device.
    const again = pushDeviceSchema.parse(await web.subscribePush(sub(PHONE)));
    expect(again.id).toBe(d.id);
    // Without a label, the user agent names it.
    const laptop = pushDeviceSchema.parse(await web.subscribePush(sub(LAPTOP)));
    expect(laptop.label).toBeTruthy();
    const state = pushStateSchema.parse(await web.getPushState());
    expect(state.devices.map((x) => x.id)).toEqual([d.id, laptop.id]);
    expect(JSON.stringify(state)).not.toContain("contract-");
  });

  it("refuses an address that is not a browser push service", async () => {
    for (const endpoint of ["https://169.254.169.254/latest", "https://example.com/push", "http://fcm.googleapis.com/fcm/send/x"]) {
      const err = await refusal(web.subscribePush(sub(endpoint)));
      expect(err.status, endpoint).toBe(400);
      expect(err.code).toBe("validation_error");
    }
    const bad = await refusal(web.subscribePush({ endpoint: PHONE, keys: { p256dh: "not base64url!", auth: AUTH } }));
    expect(bad.status).toBe(400);
  });

  it("saves the switches it is given and keeps the others", async () => {
    expect(pushPrefsSchema.parse(await web.updatePushPrefs({ runs: false }))).toEqual({ approvals: true, runs: false });
    expect(pushPrefsSchema.parse(await web.updatePushPrefs({}))).toEqual({ approvals: true, runs: false });
    expect(pushPrefsSchema.parse(await web.updatePushPrefs({ runs: true }))).toEqual({ approvals: true, runs: true });
  });

  it("sends a test to every device or one, and 404s a device that is not yours", async () => {
    fake.sent.length = 0;
    expect(pushTestResultSchema.parse(await web.sendPushTest())).toEqual({ sent: 2, removed: 0, failed: 0 });
    expect(fake.sent.map((s) => s.endpoint).sort()).toEqual([LAPTOP, PHONE].sort());
    expect(fake.sent[0]!.payload).toMatchObject({ kind: "test", url: "/settings/notifications" });
    const phone = pushStateSchema.parse(await web.getPushState()).devices.find((d) => d.fingerprint === endpointFingerprint(PHONE))!;
    expect(phone.lastSentAt).not.toBeNull();
    expect(pushTestResultSchema.parse(await web.sendPushTest(phone.id))).toEqual({ sent: 1, removed: 0, failed: 0 });
    const err = await refusal(web.sendPushTest("00000000-0000-4000-8000-000000000000"));
    expect(err.status).toBe(404);
  });

  it("an approval a run asks for reaches every device; the run's end too, unless a window is in view", async () => {
    const agent = await m.c.post<{ id: string; name: string }>("/api/agents", { name: "Ada", harness: "claude" });
    expect(agent.status, agent.text).toBe(201);
    const threads = await m.c.get<{ items: { id: string; agentId: string | null }[] }>("/api/threads");
    const threadId = threads.json.items.find((t) => t.agentId === agent.json.id)!.id;

    fake.sent.length = 0;
    m.fake!.script([
      { callTool: { name: "permission", input: { tool_name: "Bash", input: { command: "make check" }, tool_use_id: "tu_1" } } },
      ...fakeScripts.reply("Ran it."),
    ]);
    const sent = await chat.sendThreadMessage(threadId, "Run make check");
    const asked = await until(() => fake.sent.find((s) => s.payload.kind === "approvals"), "the approval notification");
    expect(asked.payload).toEqual({
      title: "Ada needs your OK",
      body: "Run a command",
      url: `/chat/${threadId}?space=${m.spaceId}`,
      tag: `approval:${threadId}`,
      kind: "approvals",
    });
    // Nothing of the command itself is on a lock screen.
    expect(JSON.stringify(fake.sent)).not.toContain("make check");
    expect(fake.sent.filter((s) => s.payload.kind === "approvals")).toHaveLength(2);

    const pending = await m.c.get<{ items: { id: string; runId: string | null }[] }>("/api/approvals?status=pending");
    const approval = pending.json.items.find((a) => a.runId === sent.run!.id)!;
    await chat.decideApproval(approval.id, "approve");
    const done = await until(() => fake.sent.find((s) => s.payload.kind === "runs"), "the run's end notification");
    expect(done.payload).toMatchObject({ title: "Ada is done", url: `/chat/${threadId}?space=${m.spaceId}`, tag: `run:${threadId}` });

    // With a window in view, a run's end stays quiet.
    await web.sendPushPresence(true);
    fake.sent.length = 0;
    const second = await chat.sendThreadMessage(threadId, "Say hi");
    await until(async () => {
      const r = await m.c.get<{ status: string }>(`/api/runs/${second.run!.id}`);
      return ["succeeded", "failed", "cancelled"].includes(r.json.status);
    }, "the second run to end");
    await m.composed.deps.push!.idle();
    expect(fake.sent.filter((s) => s.payload.kind === "runs")).toEqual([]);
    await web.sendPushPresence(false);
  });

  it("removes a device the push service calls gone", async () => {
    fake.answers.set(LAPTOP, { status: "gone", code: 410 });
    expect(pushTestResultSchema.parse(await web.sendPushTest())).toEqual({ sent: 1, removed: 1, failed: 0 });
    const left = pushStateSchema.parse(await web.getPushState()).devices;
    expect(left.map((d) => d.fingerprint)).toEqual([endpointFingerprint(PHONE)]);
  });

  it("forgets this browser by its endpoint, and a device by its id", async () => {
    await web.unsubscribePush(PHONE);
    await web.unsubscribePush(PHONE); // idempotent
    expect(pushStateSchema.parse(await web.getPushState()).devices).toEqual([]);
    const d = pushDeviceSchema.parse(await web.subscribePush(sub(PHONE)));
    await web.removePushDevice(d.id);
    expect((await refusal(web.removePushDevice(d.id))).status).toBe(404);
  });

  it("a renewed subscription replaces the old one in the same call", async () => {
    await web.subscribePush(sub(PHONE));
    const renewed = "https://web.push.apple.com/contract-phone-renewed";
    await web.subscribePush({ ...sub(renewed), replaces: PHONE });
    expect(pushStateSchema.parse(await web.getPushState()).devices.map((d) => d.fingerprint)).toEqual([
      endpointFingerprint(renewed),
    ]);
  });

  it("needs a session, and a state change needs the app's origin", async () => {
    const res = await fetch(`${m.api}/api/push`);
    expect(res.status).toBe(401);
    const csrf = await fetch(`${m.api}/api/push/prefs`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: m.c.cookie, origin: "https://evil.test" },
      body: JSON.stringify({ runs: false }),
    });
    expect(csrf.status).toBe(403);
  });
});

describe.skipIf(!reachable)("contract: web push (no keys)", () => {
  let m: Manage;
  let web: PushClient;
  beforeAll(async () => {
    m = await startManage({ mode: "fake" });
    web = await m.web<PushClient>("api/push.ts");
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("says push is off, and refuses to subscribe or test", async () => {
    const state = pushStateSchema.parse(await web.getPushState());
    expect(state).toMatchObject({ available: false, publicKey: null, devices: [] });
    const err = await refusal(web.subscribePush(sub("https://web.push.apple.com/x")));
    expect(err.status).toBe(503);
    expect(err.code).toBe("not_configured");
    expect(err.message).toMatch(/POLVO_VAPID_PUBLIC_KEY/);
    expect((await refusal(web.sendPushTest())).code).toBe("not_configured");
    // The switches and presence still answer; they cost nothing.
    expect(pushPrefsSchema.parse(await web.updatePushPrefs({ approvals: false }))).toEqual({ approvals: false, runs: true });
    await web.sendPushPresence(true);
  });
});
