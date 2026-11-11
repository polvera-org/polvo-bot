// Service worker: makes the app installable, keeps the shell reachable offline, and shows Web Push
// notifications. Network first for everything; API calls are never cached.
//
// A push carries `{ title, body, url, tag, kind }` (`pushPayloadSchema` in @polvo/shared): little
// content, no secrets. `url` is a path inside the app.
const CACHE = "polvo-shell-v5";
const SHELL = ["/", "/manifest.webmanifest", "/icon.svg", "/icons/icon-192.png", "/icons/badge.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.pathname.startsWith("/api/")) return;
  event.respondWith(
    fetch(event.request).catch(() =>
      caches.match(event.request).then((hit) => hit ?? caches.match("/")),
    ),
  );
});

/** A path inside the app, or "/" for anything else. */
function insideApp(url) {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//") ? url : "/";
}

// Every push shows a notification: Safari (and Chrome) take the subscription away from a site
// whose pushes show nothing.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const tag = typeof data.tag === "string" && data.tag ? data.tag : undefined;
  event.waitUntil(
    self.registration.showNotification(typeof data.title === "string" && data.title ? data.title : "Polvo", {
      body: typeof data.body === "string" ? data.body : "",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge.png",
      ...(tag ? { tag, renotify: true } : {}),
      data: { url: insideApp(data.url) },
    }),
  );
});

// A tap: bring an open window forward and move it there; else open one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = insideApp(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        open.postMessage({ type: "polvo:open", url: path });
        return;
      }
      await self.clients.openWindow(path);
    })(),
  );
});

function keyBytes(base64url) {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// The push service rotated or dropped the subscription: make a new one and tell the server,
// which forgets the old one in the same call. Needs a session cookie; without one this does
// nothing, and the next "Turn on" in Settings fixes it.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription || null;
      let sub = event.newSubscription || null;
      if (!sub) {
        let key = old && old.options ? old.options.applicationServerKey : null;
        if (!key) {
          const res = await fetch("/api/push", { credentials: "same-origin" });
          if (!res.ok) return;
          const state = await res.json();
          if (!state.publicKey) return;
          key = keyBytes(state.publicKey);
        }
        sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      const json = sub.toJSON();
      await fetch("/api/push/subscriptions", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: sub.endpoint,
          keys: json.keys,
          ...(old && old.endpoint !== sub.endpoint ? { replaces: old.endpoint } : {}),
        }),
      });
    })().catch(() => undefined),
  );
});
