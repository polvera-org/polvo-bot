// `/api/push`: the owner's devices and switches for Web Push. Per user, not per space, so every
// route opts out of the space check. The guard has already checked the session and, for a
// state-changing request, the origin (CSRF).
import {
  deletePushSubscription,
  deletePushSubscriptionByEndpoint,
  getPushPrefs,
  listPushSubscriptions,
  setPushPrefs,
  upsertPushSubscription,
  withLandlordDb,
  withLandlordDbTx,
} from "@polvo/db";
import type { PushSubscriptionRow } from "@polvo/db";
import {
  pushDeviceSchema,
  pushPrefsPatchSchema,
  pushPrefsSchema,
  pushPresenceInputSchema,
  pushStateSchema,
  pushSubscribeInputSchema,
  pushTestInputSchema,
  pushTestResultSchema,
  pushUnsubscribeInputSchema,
} from "@polvo/shared";
import type { PushDeviceDto } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { userOf } from "../http/context.js";
import { ApiError, invalid, notFound } from "../http/errors.js";
import { endpointFingerprint, isPushServiceUrl } from "../push/index.js";

const idParam = z.object({ id: z.uuid() });

const OFF =
  "Notifications are off on this server: it has no push keys. Set POLVO_VAPID_PUBLIC_KEY, POLVO_VAPID_PRIVATE_KEY and POLVO_VAPID_SUBJECT, then restart.";

/** Rows to DTOs: never the endpoint or the keys. */
const deviceDto = (r: PushSubscriptionRow): PushDeviceDto => ({
  id: r.id,
  label: r.label,
  fingerprint: endpointFingerprint(r.endpoint),
  createdAt: r.createdAt.toISOString(),
  lastSentAt: r.lastSentAt ? r.lastSentAt.toISOString() : null,
});

/** "iPhone, Safari" from a user agent; good enough to tell two devices apart. */
export function deviceLabel(ua: string | undefined): string {
  const s = ua ?? "";
  const device = /iPhone/.test(s)
    ? "iPhone"
    : /iPad/.test(s)
      ? "iPad"
      : /Android/.test(s)
        ? "Android"
        : /Macintosh|Mac OS X/.test(s)
          ? "Mac"
          : /Windows/.test(s)
            ? "Windows"
            : /Linux/.test(s)
              ? "Linux"
              : "A browser";
  const browser = /Edg\//.test(s)
    ? "Edge"
    : /Firefox\/|FxiOS/.test(s)
      ? "Firefox"
      : /Chrome\/|CriOS/.test(s)
        ? "Chrome"
        : /Safari\//.test(s)
          ? "Safari"
          : null;
  return browser && device !== "A browser" ? `${device}, ${browser}` : device;
}

export function pushRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps } = ctx;
  const none = { space: "none" } as const;
  const notifier = deps.push && deps.push.available ? deps.push : null;
  const publicKey = notifier ? (deps.config.vapid?.publicKey ?? null) : null;
  const requireOn = () => {
    if (!notifier || !publicKey) throw new ApiError("not_configured", OFF);
    return notifier;
  };

  app.get("/api/push", { config: none, schema: { response: { 200: pushStateSchema } } }, async (req) => {
    const user = userOf(req);
    const [rows, prefs] = await withLandlordDb(async (db) => [
      await listPushSubscriptions(db, user.id),
      await getPushPrefs(db, user.id),
    ] as const);
    return { available: publicKey !== null, publicKey, devices: rows.map(deviceDto), prefs };
  });

  app.post(
    "/api/push/subscriptions",
    { config: none, schema: { body: pushSubscribeInputSchema, response: { 200: pushDeviceSchema } } },
    async (req) => {
      requireOn();
      const user = userOf(req);
      const b = req.body;
      if (!isPushServiceUrl(b.endpoint))
        throw invalid("That address is not a browser push service this server sends to.", { reason: "endpoint" });
      const row = await withLandlordDbTx(async (db) => {
        if (b.replaces && b.replaces !== b.endpoint) await deletePushSubscriptionByEndpoint(db, user.id, b.replaces);
        return upsertPushSubscription(db, {
          userId: user.id,
          endpoint: b.endpoint,
          p256dh: b.keys.p256dh,
          auth: b.keys.auth,
          label: b.label ?? deviceLabel(req.headers["user-agent"]),
        });
      });
      return deviceDto(row);
    },
  );

  app.delete("/api/push/subscriptions/:id", { config: none, schema: { params: idParam } }, async (req, reply) => {
    const user = userOf(req);
    const ok = await withLandlordDb((db) => deletePushSubscription(db, user.id, req.params.id));
    if (!ok) throw notFound("That device");
    return reply.code(204).send();
  });

  // The browser unsubscribed: forget it by its endpoint. Idempotent.
  app.post(
    "/api/push/unsubscribe",
    { config: none, schema: { body: pushUnsubscribeInputSchema } },
    async (req, reply) => {
      const user = userOf(req);
      await withLandlordDb((db) => deletePushSubscriptionByEndpoint(db, user.id, req.body.endpoint));
      return reply.code(204).send();
    },
  );

  app.patch(
    "/api/push/prefs",
    { config: none, schema: { body: pushPrefsPatchSchema, response: { 200: pushPrefsSchema } } },
    async (req) => {
      const user = userOf(req);
      return withLandlordDb((db) => setPushPrefs(db, user.id, req.body));
    },
  );

  app.post(
    "/api/push/test",
    { config: none, schema: { body: pushTestInputSchema, response: { 200: pushTestResultSchema } } },
    async (req) => {
      const push = requireOn();
      const user = userOf(req);
      const id = req.body.deviceId;
      if (id) {
        const mine = await withLandlordDb((db) => listPushSubscriptions(db, user.id));
        if (!mine.some((r) => r.id === id)) throw notFound("That device");
      }
      return push.test(user.id, id);
    },
  );

  // A window of the app came into view or left it. Kept in memory only.
  app.post(
    "/api/push/presence",
    { config: none, schema: { body: pushPresenceInputSchema } },
    (req, reply) => {
      const user = userOf(req);
      deps.push?.presence(user.id, req.body.visible);
      return reply.code(204).send();
    },
  );
}
