import { afterEach, describe, expect, it, vi } from "vitest";

import { holdReload } from "../src/lib/reloadGuard";
import {
  createUpdateCheck,
  decideUpdate,
  fetchLatestBuild,
  hardReload,
  isSafeToReload,
  RUNNING_BUILD,
  shortBuild,
  type UpdateWatchDeps,
} from "../src/lib/update";

describe("decideUpdate", () => {
  const base = { running: "aaa", reloadedFor: null, safe: true };
  it("does nothing when the build is unknown or the same", () => {
    expect(decideUpdate({ ...base, latest: null })).toBe("none");
    expect(decideUpdate({ ...base, latest: "aaa" })).toBe("none");
  });
  it("reloads for a new build when nothing would be lost, else asks", () => {
    expect(decideUpdate({ ...base, latest: "bbb" })).toBe("reload");
    expect(decideUpdate({ ...base, latest: "bbb", safe: false })).toBe("prompt");
  });
  it("never reloads by itself twice for the same build", () => {
    expect(decideUpdate({ ...base, latest: "bbb", reloadedFor: "bbb" })).toBe("prompt");
    expect(decideUpdate({ ...base, latest: "ccc", reloadedFor: "bbb" })).toBe("reload");
  });
});

describe("fetchLatestBuild", () => {
  const answer = (status: number, body: unknown) =>
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

  it("asks without any cache and reads the build", async () => {
    const f = answer(200, { build: "bbb" });
    await expect(fetchLatestBuild(f as unknown as typeof fetch)).resolves.toBe("bbb");
    expect(f).toHaveBeenCalledWith("/version.json", expect.objectContaining({ cache: "no-store" }));
  });
  it("ignores a 404, a bad body and a network error", async () => {
    await expect(fetchLatestBuild(answer(404, {}) as unknown as typeof fetch)).resolves.toBeNull();
    await expect(
      fetchLatestBuild(answer(200, { nope: 1 }) as unknown as typeof fetch),
    ).resolves.toBeNull();
    await expect(fetchLatestBuild(() => Promise.reject(new Error("offline")))).resolves.toBeNull();
  });
});

describe("isSafeToReload", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });
  it("is safe on a quiet page", () => {
    expect(isSafeToReload()).toBe(true);
  });
  it("is not while a message is being written", () => {
    const release = holdReload();
    expect(isSafeToReload()).toBe(false);
    release();
    release();
    expect(isSafeToReload()).toBe(true);
  });
  it("is not while a dialog is open or a field has focus", () => {
    document.body.innerHTML = '<div role="dialog" aria-modal="true"></div>';
    expect(isSafeToReload()).toBe(false);
    document.body.innerHTML = "<textarea></textarea>";
    document.querySelector("textarea")!.focus();
    expect(isSafeToReload()).toBe(false);
  });
});

describe("hardReload", () => {
  it("updates the worker, deletes every cache, then reloads", async () => {
    const order: string[] = [];
    const deps = {
      updateWorker: vi.fn(() => Promise.resolve(order.push("update"))),
      cacheKeys: vi.fn(() => Promise.resolve(["polvo-shell-v5", "old"])),
      deleteCache: vi.fn((k: string) => Promise.resolve(order.push(`delete ${k}`))),
      reload: vi.fn(() => void order.push("reload")),
    };
    await hardReload(deps);
    expect(order).toEqual(["update", "delete polvo-shell-v5", "delete old", "reload"]);
  });
  it("still reloads when the worker and the caches fail", async () => {
    const reload = vi.fn();
    await hardReload({
      updateWorker: () => Promise.reject(new Error("no worker")),
      cacheKeys: () => Promise.reject(new Error("no caches")),
      deleteCache: () => Promise.resolve(true),
      reload,
    });
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe("createUpdateCheck", () => {
  function setup(over: Partial<UpdateWatchDeps> = {}) {
    let stored: string | null = null;
    const deps: UpdateWatchDeps = {
      running: "aaa",
      fetchLatest: () => Promise.resolve("bbb"),
      isSafe: () => true,
      readReloadedFor: () => stored,
      writeReloadedFor: (b) => {
        stored = b;
        return true;
      },
      reload: vi.fn(),
      prompt: vi.fn(),
      updateWorker: vi.fn(),
      ...over,
    };
    return { deps, check: createUpdateCheck(deps), stored: () => stored };
  }

  it("reloads at once for a new build when safe, and remembers it", async () => {
    const { deps, check, stored } = setup();
    await expect(check()).resolves.toBe("reload");
    expect(deps.reload).toHaveBeenCalledOnce();
    expect(deps.updateWorker).toHaveBeenCalledOnce();
    expect(stored()).toBe("bbb");
  });

  it("asks once when not safe, then reloads on a later check that is", async () => {
    let safe = false;
    const { deps, check } = setup({ isSafe: () => safe });
    await expect(check()).resolves.toBe("prompt");
    await expect(check()).resolves.toBe("prompt");
    expect(deps.prompt).toHaveBeenCalledOnce();
    expect(deps.prompt).toHaveBeenCalledWith("bbb");
    expect(deps.reload).not.toHaveBeenCalled();
    safe = true;
    await expect(check()).resolves.toBe("reload");
    expect(deps.reload).toHaveBeenCalledOnce();
  });

  it("does not loop: after reloading for a build, the same build only asks", async () => {
    const first = setup();
    await first.check();
    // The page came back still running the old bundle (a new check, same session storage).
    const again = setup({ readReloadedFor: () => first.stored() });
    await expect(again.check()).resolves.toBe("prompt");
    expect(again.deps.reload).not.toHaveBeenCalled();
  });

  it("only asks when it can't remember the build it reloads for", async () => {
    const { deps, check } = setup({ writeReloadedFor: () => false });
    await expect(check()).resolves.toBe("prompt");
    expect(deps.reload).not.toHaveBeenCalled();
  });

  it("does nothing when version.json is missing", async () => {
    const { deps, check } = setup({ fetchLatest: () => Promise.resolve(null) });
    await expect(check()).resolves.toBe("none");
    expect(deps.reload).not.toHaveBeenCalled();
    expect(deps.prompt).not.toHaveBeenCalled();
  });
});

describe("the build id", () => {
  it("reads dev under Vitest and shortens to seven characters", () => {
    expect(RUNNING_BUILD).toBe("dev");
    expect(shortBuild("0123456789abcdef")).toBe("0123456");
  });
});
