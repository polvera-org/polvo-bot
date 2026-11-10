/**
 * Installable PWA: the manifest and icons live in /public. The service worker only makes the app
 * installable and caches the shell; it never caches API responses. Dev skips it so Vite's HMR
 * isn't shadowed by a stale worker.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* not installable this time; the app works the same */
    });
  });
}
