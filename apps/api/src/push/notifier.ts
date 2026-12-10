// The one place push notifications start. It listens to two kernel events — an approval was
// requested, a run finished — asks the notice source what each one says and whom it is for, and
// delivers it to every device of that user, after the user's switches, the "only while away"
// rule, collapsing and a rate limit.
//
// Collapsing: the first notice of a tag goes out at once; repeats inside the window are held,
// and when the window closes the latest one goes out once, saying how many more there were. The
// device replaces a notification of the same tag, and the push service drops an undelivered one
// of the same topic, so a burst lands as one line.
import type { EventBus, Disposable, Logger } from "@polvo/kernel";
import { PUSH_PRESENCE_TTL_MS } from "@polvo/shared";
import type { PushPayload, PushPrefsDto, PushTestResultDto } from "@polvo/shared";

import type { Notice, NoticeSource } from "./notices.js";
import { topicOf } from "./webpush.js";
import type { PushSender, PushTarget } from "./webpush.js";

/** A stored subscription, as the notifier needs it. */
export interface PushDevice extends PushTarget {
  id: string;
}

/** The notifier's view of the database (`@polvo/db`'s push repositories in production). */
export interface PushStore {
  devices(userId: string): Promise<PushDevice[]>;
  prefs(userId: string): Promise<PushPrefsDto>;
  sent(ids: string[]): Promise<void>;
  /** Deletes subscriptions the push service called gone (404/410). */
  gone(ids: string[]): Promise<void>;
}

export interface Timers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export interface NotifierOptions {
  events: EventBus;
  /** Null when the server has no VAPID keys: nothing is sent, and nothing is listened to. */
  sender: PushSender | null;
  store: PushStore;
  source: NoticeSource;
  log: Logger;
  timers?: Timers;
  /** Repeats of one tag inside this window are folded into one. Default 60 s. */
  collapseMs?: number;
  /** At most this many notifications per user per minute. Default 8. */
  perMinute?: number;
}

export interface PushNotifier {
  /** Whether the server can send at all. */
  readonly available: boolean;
  /** A window of the app came into view (`true`, repeated while it stays there) or left it. */
  presence(userId: string, visible: boolean): void;
  /** True when no window of the app said it was in view in the last `PUSH_PRESENCE_TTL_MS`. */
  away(userId: string): boolean;
  /** The settings screen's "Send a test": one device or all, past switches and limits. */
  test(userId: string, deviceId?: string): Promise<PushTestResultDto>;
  /** Waits for every delivery in flight. For tests and shutdown. */
  idle(): Promise<void>;
  dispose(): void;
}

interface Window {
  timer: unknown;
  held: Notice | null;
  more: number;
}

const MINUTE_MS = 60_000;

/** The line a held burst ends with. */
const moreLine = (n: number, kind: Notice["kind"]): string =>
  kind === "approvals" ? `${n} more ${n === 1 ? "waits" : "wait"} for you.` : `And ${n} more ${n === 1 ? "update" : "updates"}.`;

export function createPushNotifier(o: NotifierOptions): PushNotifier {
  const timers = o.timers ?? realTimers;
  const collapseMs = o.collapseMs ?? 60_000;
  const perMinute = o.perMinute ?? 8;
  const log = o.log.child({ area: "push" });
  const seen = new Map<string, number>();
  const windows = new Map<string, Window>();
  const recent = new Map<string, number[]>();
  const inflight = new Set<Promise<unknown>>();
  let disposed = false;

  const track = <T>(p: Promise<T>): Promise<T> => {
    inflight.add(p);
    void p.finally(() => inflight.delete(p)).catch(() => undefined); // ignore: the caller handles p's own rejection
    return p;
  };

  const away = (userId: string): boolean => {
    const at = seen.get(userId);
    return at === undefined || timers.now() - at >= PUSH_PRESENCE_TTL_MS;
  };

  /** Sends one payload to every device given; removes the gone ones. */
  async function fanOut(
    devices: PushDevice[],
    payload: PushPayload,
    opts: { ttl: number; urgency: Notice["urgency"]; topic: string },
  ): Promise<PushTestResultDto> {
    const sender = o.sender;
    if (!sender || devices.length === 0) return { sent: 0, removed: 0, failed: 0 };
    const body = JSON.stringify(payload);
    const sent: string[] = [];
    const gone: string[] = [];
    let failed = 0;
    for (const d of devices) {
      const res = await sender.send(d, body, opts);
      if (res.status === "sent") sent.push(d.id);
      else if (res.status === "gone") gone.push(d.id);
      else {
        failed++;
        // The service's code and words; never the endpoint or the keys.
        log.warn({ deviceId: d.id, code: res.code, reason: res.reason }, "a push was not accepted");
      }
    }
    if (sent.length) await o.store.sent(sent);
    if (gone.length) {
      await o.store.gone(gone);
      log.info({ removed: gone.length }, "removed push subscriptions the push service no longer knows");
    }
    return { sent: sent.length, removed: gone.length, failed };
  }

  /** Under the per-user rate limit? Counts the send when it is. */
  function allow(userId: string): boolean {
    const t = timers.now();
    const list = (recent.get(userId) ?? []).filter((at) => t - at < MINUTE_MS);
    if (list.length >= perMinute) {
      recent.set(userId, list);
      return false;
    }
    list.push(t);
    recent.set(userId, list);
    return true;
  }

  async function send(userId: string, n: Notice, more: number): Promise<void> {
    if (!allow(userId)) {
      log.debug({ kind: n.kind }, "push rate limit reached; a notification was dropped");
      return;
    }
    const devices = await o.store.devices(userId);
    await fanOut(
      devices,
      { title: n.title, body: more > 0 ? `${n.body} ${moreLine(more, n.kind)}` : n.body, url: n.url, tag: n.tag, kind: n.kind },
      { ttl: n.ttl, urgency: n.urgency, topic: topicOf(n.tag) },
    );
  }

  function closeWindow(key: string, userId: string): void {
    const w = windows.get(key);
    if (!w) return;
    windows.delete(key);
    if (disposed || !w.held) return;
    const held = w.held;
    // The trailing one opens a window of its own, so a steady drip stays one line per window.
    windows.set(key, { held: null, more: 0, timer: timers.setTimeout(() => closeWindow(key, userId), collapseMs) });
    void track(send(userId, held, w.more - 1)).catch((err: unknown) => log.error({ err }, "push delivery failed"));
  }

  async function deliver(userId: string, n: Notice): Promise<void> {
    const prefs = await o.store.prefs(userId);
    if (!prefs[n.kind]) return;
    if (n.onlyWhenAway && !away(userId)) return;
    const key = `${userId}\n${n.tag}`;
    const open = windows.get(key);
    if (open) {
      open.held = n;
      open.more++;
      return;
    }
    windows.set(key, { held: null, more: 0, timer: timers.setTimeout(() => closeWindow(key, userId), collapseMs) });
    await send(userId, n, 0);
  }

  const handle =
    <E>(what: string, resolve: (e: E) => Promise<{ userIds: string[]; notice: Notice } | null>) =>
    (e: E): Promise<void> =>
      track(
        (async () => {
          if (disposed) return;
          const found = await resolve(e);
          if (!found) return;
          for (const userId of found.userIds) await deliver(userId, found.notice);
        })(),
      ).catch((err: unknown) => log.error({ err, event: what }, "push notification failed"));

  const subs: Disposable[] = o.sender
    ? [
        o.events.on("approval.requested", handle("approval.requested", (e) => o.source.approval(e))),
        o.events.on("run.finished", handle("run.finished", (e) => o.source.run(e))),
        o.events.on(
          "review.requested",
          handle("review.requested", (e) => o.source.review?.(e) ?? Promise.resolve(null)),
        ),
        o.events.on(
          "change_proposal.created",
          handle("change_proposal.created", (e) => o.source.change?.(e) ?? Promise.resolve(null)),
        ),
      ]
    : [];

  return {
    available: o.sender !== null,
    presence(userId, visible) {
      if (visible) seen.set(userId, timers.now());
      else seen.delete(userId);
    },
    away,
    async test(userId, deviceId) {
      const all = await o.store.devices(userId);
      const devices = deviceId ? all.filter((d) => d.id === deviceId) : all;
      return track(
        fanOut(
          devices,
          {
            title: "Polvo can reach this device",
            body: "Notifications work. Choose what may notify you in Settings.",
            url: "/settings/notifications",
            tag: "test",
            kind: "test",
          },
          { ttl: 600, urgency: "high", topic: topicOf("test") },
        ),
      );
    },
    async idle() {
      while (inflight.size) await Promise.allSettled([...inflight]);
    },
    dispose() {
      disposed = true;
      for (const s of subs) void s.dispose();
      for (const w of windows.values()) timers.clearTimeout(w.timer);
      windows.clear();
    },
  };
}
