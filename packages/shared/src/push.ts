import { z } from "zod";

import { isoDate } from "./common.js";

/**
 * Web Push notifications (step `web-push` of `docs/plans/health-github.flow.yaml`). Everything
 * here belongs to the signed-in owner, not to a space: a phone is subscribed once and hears from
 * every space the owner has. Routes live under `/api/push` and need no `x-space-id`.
 *
 * The browser's subscription (endpoint and keys) goes in and never comes back out: the endpoint is
 * a capability URL and the keys encrypt to the device. A device is shown by its label and a short
 * fingerprint the browser can compute from its own endpoint (see `PUSH_FINGERPRINT_LENGTH`).
 */

/** What can notify. Each one can be switched off on its own. */
export const PUSH_KINDS = [
  /** An approval or a decision waits on the owner (any needs-you, GitHub escalations included). */
  "approvals",
  /** A conversation's run finished or failed while no window of the app was in view. */
  "runs",
] as const;
export const pushKind = z.enum(PUSH_KINDS);
export type PushKind = z.infer<typeof pushKind>;

/** base64url without padding, as `PushSubscription.toJSON()` gives it. */
const b64url = (max: number) =>
  z
    .string()
    .min(8)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/, "Not base64url.");

/** What `PushSubscription.toJSON()` gives, plus the subscription it replaces, if any. */
export const pushSubscribeInputSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
  keys: z.object({
    /** The device's P-256 public key, uncompressed (65 bytes, 87 characters). */
    p256dh: b64url(128),
    /** The 16-byte auth secret. */
    auth: b64url(64),
  }),
  expirationTime: z.number().nullable().optional(),
  /** A name for the device. Default: worked out from the browser's user agent. */
  label: z.string().trim().min(1).max(80).optional(),
  /** The endpoint this one replaces (`pushsubscriptionchange`): removed in the same call. */
  replaces: z.url().max(2048).optional(),
});
export type PushSubscribeInput = z.input<typeof pushSubscribeInputSchema>;

/** Forget the subscription of this browser, by its endpoint (the browser unsubscribed). */
export const pushUnsubscribeInputSchema = z.object({ endpoint: z.url().max(2048) });
export type PushUnsubscribeInput = z.infer<typeof pushUnsubscribeInputSchema>;

export const pushDeviceSchema = z.object({
  id: z.uuid(),
  /** "iPhone, Safari", "Mac, Chrome". */
  label: z.string(),
  /** The endpoint's fingerprint (see `PUSH_FINGERPRINT_LENGTH`): lets a browser find its own row. */
  fingerprint: z.string(),
  createdAt: isoDate,
  /** The last time a notification was handed to this device's push service. */
  lastSentAt: isoDate.nullable(),
});
export type PushDeviceDto = z.infer<typeof pushDeviceSchema>;

export const pushPrefsSchema = z.object({
  approvals: z.boolean(),
  runs: z.boolean(),
});
export type PushPrefsDto = z.infer<typeof pushPrefsSchema>;

export const pushPrefsPatchSchema = pushPrefsSchema.partial();
export type PushPrefsPatch = z.infer<typeof pushPrefsPatchSchema>;

/** `GET /api/push`: whether this server can send, its public key, the devices and the switches. */
export const pushStateSchema = z.object({
  /** False when the server has no VAPID keys: nothing can be subscribed or sent. */
  available: z.boolean(),
  /** The VAPID public key (base64url), for `pushManager.subscribe`. Null when not available. */
  publicKey: z.string().nullable(),
  devices: z.array(pushDeviceSchema),
  prefs: pushPrefsSchema,
});
export type PushStateDto = z.infer<typeof pushStateSchema>;

/** `POST /api/push/test`: one device, or every device when `deviceId` is left out. */
export const pushTestInputSchema = z.object({ deviceId: z.uuid().optional() });
export type PushTestInput = z.infer<typeof pushTestInputSchema>;

export const pushTestResultSchema = z.object({
  /** Accepted by the push service. Delivery to the phone is the push service's business. */
  sent: z.number().int().nonnegative(),
  /** The push service said the subscription is gone (404/410): the device was removed. */
  removed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});
export type PushTestResultDto = z.infer<typeof pushTestResultSchema>;

/** `POST /api/push/presence`: a window of the app came into view or left it. */
export const pushPresenceInputSchema = z.object({ visible: z.boolean() });
export type PushPresenceInput = z.infer<typeof pushPresenceInputSchema>;

/** How often a visible window says so, and how long the server believes it. */
export const PUSH_PRESENCE_BEAT_MS = 60_000;
export const PUSH_PRESENCE_TTL_MS = 90_000;

/**
 * What the service worker gets, decrypted. Little content and no secrets: it shows on a lock
 * screen. `tag` collapses repeats on the device; `url` is a path inside the app.
 */
export const pushPayloadSchema = z.object({
  title: z.string().max(120),
  body: z.string().max(240),
  url: z.string().startsWith("/"),
  tag: z.string().max(64),
  kind: z.union([pushKind, z.literal("test")]),
});
export type PushPayload = z.infer<typeof pushPayloadSchema>;

/**
 * A device's fingerprint: the first `PUSH_FINGERPRINT_LENGTH` base64url characters (no padding)
 * of the SHA-256 of its endpoint's UTF-8 bytes. The server (node:crypto) and the browser
 * (`crypto.subtle`) each compute it, so the endpoint never has to be sent back. This package has
 * no crypto of its own, by design (zod only).
 */
export const PUSH_FINGERPRINT_LENGTH = 16;
