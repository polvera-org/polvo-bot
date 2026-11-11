import type { PushSubscribeInput } from "@polvo/shared";
import { useEffect } from "react";
import { useNavigate } from "react-router";

import { isMockTransport } from "../api/transport";

/**
 * Web Push, the browser side: can this browser do it, what the owner allowed, and this device's
 * subscription through the service worker (`public/sw.js`). The server side is `api/push.ts`.
 *
 * The demo (mock transport) has no push server, so there this device's subscription is pretended,
 * in localStorage, and the screen can be walked through end to end.
 */

export type PushPermission = NotificationPermission | "unsupported";

export interface PushEnv {
  /** Service worker, PushManager and Notification are all there. */
  supported: boolean;
  permission: PushPermission;
  /** iPhone or iPad (iPadOS says it is a Mac; touch gives it away). */
  ios: boolean;
  /** Opened from the Home Screen or as an installed app. */
  standalone: boolean;
  /** iOS in a Safari tab: push only works once the app is on the Home Screen. */
  needsInstall: boolean;
}

const MOCK_KEY = "polvo.mock.push";

/** The demo has no push server behind it, so this device's subscription is always pretended. */
const fakeMode = (): boolean => isMockTransport();

function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  try {
    return typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches;
  } catch {
    return false;
  }
}

/** What this browser can do right now. Cheap; read it on render. */
export function readPushEnv(): PushEnv {
  const ios = isIos();
  const standalone = isStandalone();
  if (fakeMode()) {
    const granted = readFake() !== null;
    return {
      supported: true,
      permission: granted ? "granted" : "default",
      ios,
      standalone,
      needsInstall: ios && !standalone,
    };
  }
  const supported =
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;
  return {
    supported,
    permission: supported ? Notification.permission : "unsupported",
    ios,
    standalone,
    // Safari on iOS only exposes push to a Home Screen app (iOS 16.4 and later).
    needsInstall: ios && !standalone,
  };
}

export { fingerprintOf } from "./pushFingerprint";

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function readFake(): string | null {
  try {
    return localStorage.getItem(MOCK_KEY);
  } catch {
    return null;
  }
}

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!("serviceWorker" in navigator)) return undefined;
  return navigator.serviceWorker.getRegistration("/");
}

/** This device's endpoint, when it is subscribed. */
export async function deviceEndpoint(): Promise<string | null> {
  if (fakeMode()) return readFake();
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  return sub?.endpoint ?? null;
}

export class PushSetupError extends Error {
  constructor(
    readonly reason: "denied" | "dismissed" | "no-worker" | "unsupported",
    message: string,
  ) {
    super(message);
    this.name = "PushSetupError";
  }
}

/**
 * Asks for permission and subscribes this device. Call it straight from a click: Safari only
 * shows the prompt from a user gesture, so the permission request is the first thing awaited.
 */
export async function subscribeDevice(publicKey: string): Promise<PushSubscribeInput> {
  if (fakeMode()) {
    const endpoint = readFake() ?? `https://fcm.googleapis.com/fcm/send/demo-${crypto.randomUUID()}`;
    try {
      localStorage.setItem(MOCK_KEY, endpoint);
    } catch {
      /* the demo forgets on reload */
    }
    return { endpoint, keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
  }
  const env = readPushEnv();
  if (!env.supported) throw new PushSetupError("unsupported", "This browser can't receive notifications.");
  const permission = await Notification.requestPermission();
  if (permission === "denied")
    throw new PushSetupError("denied", "Notifications are blocked for Polvo in this browser's settings.");
  if (permission !== "granted") throw new PushSetupError("dismissed", "Notifications were not allowed.");
  const reg = await registration();
  if (!reg)
    throw new PushSetupError(
      "no-worker",
      "Polvo's background helper isn't running. Reload the page; in development, use a production build.",
    );
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  const json = sub.toJSON();
  return {
    endpoint: sub.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
  };
}

/** Unsubscribes this device in the browser. Returns the endpoint it had, for the server. */
export async function unsubscribeDevice(): Promise<string | null> {
  if (fakeMode()) {
    const endpoint = readFake();
    try {
      localStorage.removeItem(MOCK_KEY);
    } catch {
      /* nothing to forget */
    }
    return endpoint;
  }
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (!sub) return null;
  await sub.unsubscribe();
  return sub.endpoint;
}

/**
 * A tap on a notification while a window is open: the service worker focuses it and posts the
 * path, and this moves the app there without a reload.
 */
export function useNotificationClicks(): void {
  const navigate = useNavigate();
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: unknown; url?: unknown } | null;
      if (data?.type !== "polvo:open" || typeof data.url !== "string") return;
      // Only a path inside the app.
      if (!data.url.startsWith("/") || data.url.startsWith("//")) return;
      void navigate(data.url);
    };
    sw.addEventListener("message", onMessage);
    return () => sw.removeEventListener("message", onMessage);
  }, [navigate]);
}
