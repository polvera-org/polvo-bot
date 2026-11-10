// Contract: spaces and the active-space rules, as the web app's client (`apps/web/src/api/spaces.ts`,
// `state/activeSpace.ts`, `queryClient.ts`) uses them against the composed server.
import { spaceSchema, threadSchema } from "@polvo/shared";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, removeDir, startStack, tempDir, throwawayDb } from "../e2e/support/stack.js";
import type { Stack } from "../e2e/support/stack.js";
import { loadWebClient } from "./support/web.js";
import type { Browser, WebClient, WebState } from "./support/web.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("contract: spaces", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let web: WebClient;
  let state: WebState;
  let browser: Browser;
  let restore: () => void;
  let first: string;

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    stack = await startStack({ dbUrl: db.url, dataDir });
    ({ web, state, browser, restore } = await loadWebClient(stack.urls.api));
    first = (await web.runSetup({ name: "Ana", email: "ana@test.invalid", password: "correct horse battery", spaceName: "Home" })).spaceId;
  });
  afterAll(async () => {
    restore?.();
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("listSpaces: the first space, owned, with no space header needed", async () => {
    state.setActiveSpaceId(null);
    const items = z.array(spaceSchema).parse(await web.listSpaces());
    expect(items).toEqual([expect.objectContaining({ id: first, name: "Home", role: "owner" })]);
  });

  it("createSpace and renameSpace: a second space, then a new name; slugs stay unique", async () => {
    const made = spaceSchema.parse(await web.createSpace("Side project"));
    expect(made).toMatchObject({ name: "Side project", slug: "side-project", role: "owner" });
    // Spaces made later take the browser's time zone too.
    expect(made.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    // A name that is not a time zone is refused rather than stored.
    const odd = await browser.rawFetch(`${browser.base}/api/spaces`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: browser.origin, cookie: browser.cookieHeader },
      body: JSON.stringify({ name: "Odd", timeZone: "Mars/Olympus" }),
    });
    expect(odd.status).toBe(400);
    const twin = spaceSchema.parse(await web.createSpace("Side project"));
    expect(twin.slug).toBe("side-project-2");
    const renamed = spaceSchema.parse(await web.renameSpace(made.id, "Shop"));
    expect(renamed).toMatchObject({ id: made.id, name: "Shop" });
    expect((await web.listSpaces()).map((s) => s.name).sort()).toEqual(["Home", "Shop", "Side project"]);
  });

  it("the active space travels as x-space-id: each space has its own chats", async () => {
    const spaces = await web.listSpaces();
    const home = spaces.find((s) => s.name === "Home")!;
    const shop = spaces.find((s) => s.name === "Shop")!;
    state.setActiveSpaceId(home.id);
    const inHome = z.array(threadSchema).parse(await web.listThreads());
    state.setActiveSpaceId(shop.id);
    const inShop = z.array(threadSchema).parse(await web.listThreads());
    expect(inShop).toEqual([]);
    expect(inHome.every((t) => !inShop.some((s) => s.id === t.id))).toBe(true);
  });

  it("an unknown or foreign space id is space_forbidden, heard by the app so it can pick another", async () => {
    const heard: string[] = [];
    const off = web.addApiErrorListener((err) => heard.push(err.code));
    state.setActiveSpaceId("00000000-0000-4000-8000-000000000000");
    const err = await web.listThreads().catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 403, code: "space_forbidden" });
    expect(heard).toContain("space_forbidden");
    expect(web.errorMessage(err, "x")).toMatch(/isn't available any more/);
    off();
    state.setActiveSpaceId(first);
  });

  it("no space at all: space routes refuse, host routes still answer", async () => {
    state.setActiveSpaceId(null);
    await expect(web.listThreads()).rejects.toMatchObject({ code: "space_forbidden" });
    expect((await web.listSpaces()).length).toBe(3);
    expect(browser.log.filter((l) => l === "GET /api/spaces").length).toBeGreaterThan(0);
    state.setActiveSpaceId(first);
  });

  it("signed out, spaces need a sign-in too", async () => {
    await web.signOut();
    await expect(web.listSpaces()).rejects.toMatchObject({ status: 401 });
    await web.signIn({ email: "ana@test.invalid", password: "correct horse battery" });
    expect((await web.listSpaces()).length).toBe(3);
  });

  it("archiveSpace: 204, gone from the list, its requests refused; the last space cannot go", async () => {
    const spaces = await web.listSpaces();
    const shop = spaces.find((s) => s.name === "Shop")!;
    const twin = spaces.find((s) => s.name === "Side project")!;
    expect(await web.archiveSpace(shop.id)).toBeUndefined();
    expect((await web.listSpaces()).map((s) => s.name).sort()).toEqual(["Home", "Side project"]);
    state.setActiveSpaceId(shop.id);
    await expect(web.listThreads()).rejects.toMatchObject({ status: 403, code: "space_forbidden" });
    state.setActiveSpaceId(first);
    // Archived already: not found, as if it were not there.
    await expect(web.archiveSpace(shop.id)).rejects.toMatchObject({ status: 404 });

    await web.archiveSpace(twin.id);
    const last = await web.archiveSpace(first).catch((e: unknown) => e);
    expect(last).toMatchObject({ status: 409, code: "conflict", details: { reason: "last_space" } });
    expect(web.errorMessage(last, "x")).toMatch(/only space/);
    expect((await web.listSpaces()).map((s) => s.id)).toEqual([first]);
    expect((await web.listThreads()).length).toBeGreaterThanOrEqual(0);
  });
});
