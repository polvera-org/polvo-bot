/**
 * Notices a newer build of the web app and moves to it.
 *
 * An installed app on iOS stays suspended in memory: going back to it never reloads the page, so
 * the old bundle would run until the app is killed, whatever the service worker does. So the app
 * asks `/version.json` (written by vite.config.ts, served `no-store`) which build is out whenever
 * it comes back on screen, on a back-forward restore, and every ten minutes while on screen. When
 * the build differs it reloads at once if nothing would be lost, else it asks with a toast and
 * reloads by itself the next time it comes back on screen with nothing to lose.
 *
 * It never loops: the build it reloaded for is kept in sessionStorage, and it never reloads by
 * itself twice for the same build. Dev and a missing `version.json` turn it all off.
 */
import { reloadHeld } from "./reloadGuard";

/** This bundle's build id; "dev" under Vitest, where nothing defines it. */
export const RUNNING_BUILD: string = typeof __POLVO_BUILD__ === "string" ? __POLVO_BUILD__ : "dev";

/** The id as shown to people: a commit's first seven characters. */
export const shortBuild = (build: string): string => build.slice(0, 7);

export const CHECK_EVERY_MS = 10 * 60 * 1000;
const RELOADED_FOR = "polvo.update.reloadedFor";

export type UpdateStep = "none" | "reload" | "prompt";

/**
 * What to do about the build that is out. `latest` null: unknown (no version.json, offline), so
 * nothing. Same build: nothing. Already reloaded once for it: only ask, never reload again.
 */
export function decideUpdate(o: {
  running: string;
  latest: string | null;
  reloadedFor: string | null;
  safe: boolean;
}): UpdateStep {
  if (o.latest === null || o.latest === o.running) return "none";
  if (o.reloadedFor === o.latest) return "prompt";
  return o.safe ? "reload" : "prompt";
}

const versionShape = (v: unknown): string | null =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as { build?: unknown }).build === "string" &&
  (v as { build: string }).build.trim() !== ""
    ? (v as { build: string }).build.trim()
    : null;

/** The build the server has out, or null when it can't be told (404, offline, not JSON). */
export async function fetchLatestBuild(
  fetchFn: typeof fetch = (...a) => fetch(...a),
): Promise<string | null> {
  try {
    const res = await fetchFn("/version.json", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return null;
    return versionShape(await res.json());
  } catch {
    return null;
  }
}

/**
 * True when reloading loses nothing: no message being written (lib/reloadGuard), no dialog or sheet
 * open, and no field being typed in.
 */
export function isSafeToReload(doc: Document = document): boolean {
  if (reloadHeld()) return false;
  if (doc.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]'))
    return false;
  const el = doc.activeElement;
  if (el instanceof HTMLElement) {
    if (el.isContentEditable) return false;
    if (el instanceof HTMLTextAreaElement) return false;
    if (
      el instanceof HTMLInputElement &&
      !["button", "checkbox", "radio", "submit", "reset"].includes(el.type)
    )
      return false;
  }
  return true;
}

export interface HardReloadDeps {
  /** Ask the service worker to look for a new sw.js. */
  updateWorker: () => Promise<unknown>;
  cacheKeys: () => Promise<string[]>;
  deleteCache: (key: string) => Promise<unknown>;
  reload: () => void;
}

function browserDeps(): HardReloadDeps {
  const hasCaches = typeof caches !== "undefined";
  return {
    updateWorker: async () => {
      if (!("serviceWorker" in navigator)) return;
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
    },
    cacheKeys: () => (hasCaches ? caches.keys() : Promise.resolve([])),
    deleteCache: (key) => (hasCaches ? caches.delete(key) : Promise.resolve(false)),
    reload: () => window.location.reload(),
  };
}

/**
 * Throw away every copy of the app this device keeps, then reload: the service worker looks for a
 * new version, Cache Storage is emptied, the page loads fresh. Any step failing still reloads.
 */
export async function hardReload(deps: HardReloadDeps = browserDeps()): Promise<void> {
  try {
    await deps.updateWorker();
  } catch {
    /* no worker, or the check failed: the reload still fetches the newest page */
  }
  try {
    const keys = await deps.cacheKeys();
    await Promise.all(keys.map((k) => deps.deleteCache(k).catch(() => undefined)));
  } catch {
    /* Cache Storage unavailable: nothing to clear */
  }
  deps.reload();
}

export interface UpdateWatchDeps {
  running: string;
  fetchLatest: () => Promise<string | null>;
  isSafe: () => boolean;
  /** The build the last automatic reload was for (sessionStorage). */
  readReloadedFor: () => string | null;
  /** Remember it; false when it could not be kept (then reloading by itself could loop). */
  writeReloadedFor: (build: string) => boolean;
  reload: () => void | Promise<void>;
  /** Show the "Polvo was updated" toast for this build. */
  prompt: (build: string) => void;
  updateWorker: () => void;
}

/** One check: ask which build is out and act on it. Overlapping calls share one check. */
export function createUpdateCheck(deps: UpdateWatchDeps): () => Promise<UpdateStep> {
  const prompted = new Set<string>();
  let inFlight: Promise<UpdateStep> | null = null;
  const run = async (): Promise<UpdateStep> => {
    deps.updateWorker();
    const latest = await deps.fetchLatest();
    let step = decideUpdate({
      running: deps.running,
      latest,
      reloadedFor: deps.readReloadedFor(),
      safe: deps.isSafe(),
    });
    if (step === "reload" && latest !== null && !deps.writeReloadedFor(latest)) step = "prompt";
    if (step === "reload") await deps.reload();
    else if (step === "prompt" && latest !== null && !prompted.has(latest)) {
      prompted.add(latest);
      deps.prompt(latest);
    }
    return step;
  };
  return () => {
    inFlight ??= run().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}

function readSession(): string | null {
  try {
    return sessionStorage.getItem(RELOADED_FOR);
  } catch {
    return null;
  }
}

function writeSession(build: string): boolean {
  try {
    sessionStorage.setItem(RELOADED_FOR, build);
    return sessionStorage.getItem(RELOADED_FOR) === build;
  } catch {
    return false;
  }
}

/**
 * Start watching for new builds in this window (production only). Returns the way to stop.
 * `prompt` shows the toast; its action should call `hardReload()`.
 */
export function startUpdateWatch(prompt: (build: string) => void): () => void {
  if (!import.meta.env.PROD || RUNNING_BUILD === "dev") return () => undefined;
  const deps = browserDeps();
  const check = createUpdateCheck({
    running: RUNNING_BUILD,
    fetchLatest: () => fetchLatestBuild(),
    isSafe: () => isSafeToReload(),
    readReloadedFor: readSession,
    writeReloadedFor: writeSession,
    reload: () => hardReload(deps),
    prompt,
    updateWorker: () => void deps.updateWorker().catch(() => undefined),
  });
  const onScreen = () => document.visibilityState === "visible";
  const onVisibility = () => {
    if (onScreen()) void check();
  };
  const onPageShow = (e: PageTransitionEvent) => {
    if (e.persisted) void check();
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pageshow", onPageShow);
  const timer = window.setInterval(() => {
    if (onScreen()) void check();
  }, CHECK_EVERY_MS);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pageshow", onPageShow);
    window.clearInterval(timer);
  };
}
