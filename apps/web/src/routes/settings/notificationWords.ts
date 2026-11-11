import type { StatusTone } from "@polvo/ui";

import type { PushEnv } from "../../lib/push";

/**
 * The words of Settings › Notifications, as plain functions so they are tested without a browser.
 * Checked against the glossary: "notifications", never "push" or "subscription".
 */

export type DeviceState =
  /** The server has no push keys: nothing to do on this device. */
  | "server-off"
  /** An iPhone or iPad in a Safari tab: add to the Home Screen first. */
  | "install-first"
  | "unsupported"
  | "blocked"
  | "on"
  | "off";

export function deviceState(o: { env: PushEnv; available: boolean; subscribed: boolean }): DeviceState {
  if (!o.available) return "server-off";
  if (o.env.needsInstall) return "install-first";
  if (!o.env.supported) return "unsupported";
  if (o.env.permission === "denied") return "blocked";
  return o.subscribed && o.env.permission === "granted" ? "on" : "off";
}

export const DEVICE_WORDS: Record<DeviceState, { tone: StatusTone; label: string; line: string }> = {
  "server-off": {
    tone: "quiet",
    label: "Off on this server",
    line: "Polvo has no notification keys yet. Whoever runs it sets POLVO_VAPID_PUBLIC_KEY, POLVO_VAPID_PRIVATE_KEY and POLVO_VAPID_SUBJECT, then restarts it.",
  },
  "install-first": {
    tone: "needs",
    label: "Add Polvo to your Home Screen first",
    line: "On an iPhone, notifications only reach an app on the Home Screen. Tap Share, then Add to Home Screen, then open Polvo from there and come back here.",
  },
  unsupported: {
    tone: "quiet",
    label: "Not in this browser",
    line: "This browser can't receive notifications. Try Safari on an iPhone, or Chrome, Edge or Firefox.",
  },
  blocked: {
    tone: "failed",
    label: "Blocked",
    line: "Notifications for Polvo are blocked in this browser. Allow them in its site settings (on an iPhone: Settings, Notifications, Polvo), then come back.",
  },
  on: {
    tone: "done",
    label: "On",
    line: "This device gets the notifications you choose below.",
  },
  off: {
    tone: "quiet",
    label: "Off",
    line: "Turn them on to hear from Polvo when something needs you, even with the app closed.",
  },
};

/** "Added 10 Nov · last one 2 min ago". */
export function deviceLine(d: { createdAt: string; lastSentAt: string | null }, now = Date.now()): string {
  const added = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(new Date(d.createdAt));
  if (!d.lastSentAt) return `Added ${added}. Nothing sent yet.`;
  return `Added ${added}. Last one ${ago(Date.parse(d.lastSentAt), now)}.`;
}

function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.round(h / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** The toast after "Send a test". */
export function testResult(r: { sent: number; removed: number; failed: number }): {
  title: string;
  description?: string;
  ok: boolean;
} {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  if (r.sent === 0 && r.removed === 0 && r.failed === 0)
    return { title: "No devices to send to", description: "Turn notifications on first.", ok: false };
  const extra = [
    r.removed ? `${n(r.removed, "device was", "devices were")} gone and removed.` : "",
    r.failed ? `${n(r.failed, "device", "devices")} didn't take it. Try again in a minute.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (r.sent === 0) return { title: "The test didn't go out", ok: false, ...(extra ? { description: extra } : {}) };
  return {
    title: `Sent to ${n(r.sent, "device", "devices")}`,
    description: extra || "It should arrive in a few seconds.",
    ok: true,
  };
}
