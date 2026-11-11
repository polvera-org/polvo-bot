import {
  pushPrefsPatchSchema,
  pushPresenceInputSchema,
  pushSubscribeInputSchema,
  pushTestInputSchema,
  pushUnsubscribeInputSchema,
  type PushDeviceDto,
  type PushPrefsDto,
  type PushStateDto,
  type PushTestResultDto,
} from "@polvo/shared";

import { fingerprintOf } from "../../lib/pushFingerprint";
import { notFound, parse, route, type MockContext } from "../http";

/**
 * `/api/push` in the demo: the owner's devices and switches, as the real API answers them. Nothing
 * is ever sent; "Send a test" stamps the devices and says how many there were. The demo server
 * always has push keys (the real one says `available: false` without them).
 */

/** A well-formed VAPID public key (65 bytes, base64url). Never used to send anything. */
export const MOCK_VAPID_PUBLIC_KEY =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";

export const PUSH_TABLES = { devices: "pushDevices", prefs: "pushPrefs" } as const;

type DeviceRow = PushDeviceDto & { endpoint: string };
type PrefsRow = PushPrefsDto & { id: "owner" };

const prefsOf = (ctx: MockContext): PushPrefsDto => {
  const row = ctx.db.table<PrefsRow>(PUSH_TABLES.prefs).get("owner");
  return { approvals: row?.approvals ?? true, runs: row?.runs ?? true };
};

const devices = (ctx: MockContext): DeviceRow[] =>
  ctx.db
    .table<DeviceRow>(PUSH_TABLES.devices)
    .all()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

const dto = ({ endpoint: _drop, ...d }: DeviceRow): PushDeviceDto => d;

/** "iPhone, Safari" from the demo browser's user agent. */
function labelOf(): string {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const device = /iPhone/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "This browser";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox/.test(ua) ? "Firefox" : /Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : null;
  return browser && device !== "This browser" ? `${device}, ${browser}` : device;
}

export const routes = [
  route("GET", "/push", (ctx): PushStateDto => ({
    available: true,
    publicKey: MOCK_VAPID_PUBLIC_KEY,
    devices: devices(ctx).map(dto),
    prefs: prefsOf(ctx),
  })),

  route("POST", "/push/subscriptions", async (ctx): Promise<PushDeviceDto> => {
    const b = parse(pushSubscribeInputSchema, ctx.body);
    const table = ctx.db.table<DeviceRow>(PUSH_TABLES.devices);
    if (b.replaces) table.removeWhere((d) => d.endpoint === b.replaces);
    const existing = table.find((d) => d.endpoint === b.endpoint);
    if (existing) return dto(table.update(existing.id, { label: b.label ?? existing.label })!);
    const row: DeviceRow = {
      id: ctx.uuid(),
      endpoint: b.endpoint,
      label: b.label ?? labelOf(),
      fingerprint: await fingerprintOf(b.endpoint),
      createdAt: ctx.now(),
      lastSentAt: null,
    };
    return dto(table.insert(row));
  }),

  route("DELETE", "/push/subscriptions/:id", (ctx) => {
    if (!ctx.db.table<DeviceRow>(PUSH_TABLES.devices).remove(ctx.params.id ?? "")) throw notFound("That device");
    return undefined;
  }),

  route("POST", "/push/unsubscribe", (ctx) => {
    const { endpoint } = parse(pushUnsubscribeInputSchema, ctx.body);
    ctx.db.table<DeviceRow>(PUSH_TABLES.devices).removeWhere((d) => d.endpoint === endpoint);
    return undefined;
  }),

  route("PATCH", "/push/prefs", (ctx): PushPrefsDto => {
    const patch = parse(pushPrefsPatchSchema, ctx.body);
    const next: PrefsRow = { id: "owner", ...prefsOf(ctx), ...patch };
    const table = ctx.db.table<PrefsRow>(PUSH_TABLES.prefs);
    if (table.get("owner")) table.update("owner", next);
    else table.insert(next);
    return { approvals: next.approvals, runs: next.runs };
  }),

  route("POST", "/push/test", (ctx): PushTestResultDto => {
    const { deviceId } = parse(pushTestInputSchema, ctx.body);
    const table = ctx.db.table<DeviceRow>(PUSH_TABLES.devices);
    const all = devices(ctx);
    if (deviceId && !all.some((d) => d.id === deviceId)) throw notFound("That device");
    const targets = deviceId ? all.filter((d) => d.id === deviceId) : all;
    for (const d of targets) table.update(d.id, { lastSentAt: ctx.now() });
    return { sent: targets.length, removed: 0, failed: 0 };
  }),

  route("POST", "/push/presence", (ctx) => {
    parse(pushPresenceInputSchema, ctx.body);
    return undefined;
  }),
];
