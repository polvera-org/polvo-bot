// Contract: hard delete of a space and of the whole account (Settings › About › Danger zone), as
// the web app's client (`apps/web/src/api/settings.ts`) drives it against the composed server.
// Every refusal is checked on the server (phrase, password, origin), and a success leaves no
// schema, no landlord row and no file of what was deleted.
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { deleteResult } from "@polvo/shared";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Client, SKIP_MESSAGE, dbReachable, removeDir, startStack, tempDir, throwawayDb, until } from "../e2e/support/stack.js";
import type { Stack } from "../e2e/support/stack.js";
import { loadWebClient } from "./support/web.js";
import type { Browser, WebClient, WebState } from "./support/web.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const OWNER = { name: "Ana", email: "ana@test.invalid", password: "correct horse battery" };
const PER_SPACE = ["repos", "checkouts", "scratch", "memory", "agent-home", "harness-state", "policy", "pages/spaces"];
const TERMINAL = new Set(["succeeded", "failed", "cancelled", "capped", "timed_out"]);

describe.skipIf(!reachable)("contract: hard delete", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let web: WebClient;
  let state: WebState;
  let browser: Browser;
  let restore: () => void;
  let home: string;

  const q = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      return (await c.query<T>(sql, params)).rows;
    } finally {
      await c.end();
    }
  };
  const schemas = async () =>
    (await q<{ schema_name: string }>("select schema_name from information_schema.schemata where schema_name like 'space\\_%'")).map(
      (r) => r.schema_name,
    );
  const count = async (table: string) => (await q<{ n: number }>(`select count(*)::int as n from "${table}"`))[0]!.n;
  const hexOf = (id: string) => id.replaceAll("-", "");

  /** Files where a space keeps them, with a published page version stored read-only. */
  function plantFiles(spaceId: string): void {
    const hex = hexOf(spaceId);
    for (const root of PER_SPACE) {
      const dir = path.join(dataDir, root, hex, "x");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "file.txt"), "data");
    }
    const deploy = path.join(dataDir, "pages/spaces", hex, "page", "deploys", "v1");
    if (existsSync(deploy)) return;
    mkdirSync(deploy, { recursive: true });
    writeFileSync(path.join(deploy, "index.html"), "<p>live</p>");
    chmodSync(path.join(deploy, "index.html"), 0o444);
    chmodSync(deploy, 0o555);
  }

  async function oneRun(spaceId: string): Promise<string> {
    const raw = new Client(stack.urls.api);
    raw.cookie = browser.cookieHeader;
    raw.space = spaceId;
    const agent = await raw.post<{ id: string }>("/api/agents", { name: "Rita", harness: "claude" });
    expect(agent.status, agent.text).toBe(201);
    state.setActiveSpaceId(spaceId);
    const thread = (await web.listThreads()).find((t) => t.agentId === agent.json.id)!;
    const sent = await web.sendThreadMessage(thread.id, "Hello");
    const runId = sent.run!.id;
    await until(async () => {
      const run = (await raw.get<{ status: string }>(`/api/runs/${runId}`)).json;
      return TERMINAL.has(run.status) ? run : null;
    }, `run ${runId} to end`);
    return runId;
  }

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    stack = await startStack({ dbUrl: db.url, dataDir });
    ({ web, state, browser, restore } = await loadWebClient(stack.urls.api));
    home = (await web.runSetup({ ...OWNER, spaceName: "Home" })).spaceId;
    state.setActiveSpaceId(home);
  });
  afterAll(async () => {
    restore?.();
    await stack?.stop();
    await db?.drop();
    if (dataDir) {
      // A failed test may leave a read-only page version behind.
      try {
        for (const d of readdirSync(path.join(dataDir, "pages/spaces"), { recursive: true }))
          chmodSync(path.join(dataDir, "pages/spaces", String(d)), 0o755);
      } catch {
        /* nothing left */
      }
      removeDir(dataDir);
    }
  });

  it("deleteSpace: a phrase that is not exact, or a wrong password, deletes nothing", async () => {
    const shop = await web.createSpace("Shop");
    for (const confirm of ["sudo delete shop", "delete Shop", "sudo delete Home", ""]) {
      const err = await web.deleteSpace(shop.id, { confirm, password: OWNER.password }).catch((e: unknown) => e);
      expect(err).toMatchObject({ status: 400, code: "validation_error", details: { reason: "phrase" } });
    }
    const wrong = await web.deleteSpace(shop.id, { confirm: "sudo delete Shop", password: "not the password" }).catch((e: unknown) => e);
    expect(wrong).toMatchObject({ status: 403, code: "forbidden", details: { reason: "password" } });
    expect(web.errorMessage(wrong, "x")).toBe("That password isn't right.");
    expect((await web.listSpaces()).map((s) => s.name).sort()).toEqual(["Home", "Shop"]);
    expect(await schemas()).toContain(`space_${hexOf(shop.id)}`);
  });

  it("deleteSpace: refused from another origin (CSRF), and without a session", async () => {
    const shop = (await web.listSpaces()).find((s) => s.name === "Shop")!;
    const body = JSON.stringify({ confirm: "sudo delete Shop", password: OWNER.password });
    const forged = await browser.rawFetch(`${browser.base}/api/spaces/${shop.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json", origin: "https://evil.example", cookie: browser.cookieHeader },
      body,
    });
    expect(forged.status).toBe(403);
    expect(await forged.json()).toMatchObject({ error: { code: "csrf_forbidden" } });
    const anon = await browser.rawFetch(`${browser.base}/api/spaces/${shop.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json", origin: browser.origin },
      body,
    });
    expect(anon.status).toBe(401);
    expect((await web.listSpaces()).map((s) => s.name)).toContain("Shop");
  });

  it("deleteSpace: the schema, the rows, the runs and every file of that space go; the other space stays", async () => {
    const shop = (await web.listSpaces()).find((s) => s.name === "Shop")!;
    const runId = await oneRun(shop.id);
    // A run removes its folder when it ends; one a crash left behind is found by its id.
    mkdirSync(path.join(dataDir, "runs", runId), { recursive: true });
    writeFileSync(path.join(dataDir, "runs", runId, "left.txt"), "x");
    plantFiles(shop.id);
    plantFiles(home);
    state.setActiveSpaceId(home);

    const res = deleteResult.parse(await web.deleteSpace(shop.id, { confirm: "  sudo delete Shop ", password: OWNER.password }));
    expect(res.leftovers).toEqual([]);

    expect(await schemas()).not.toContain(`space_${hexOf(shop.id)}`);
    expect(await schemas()).toContain(`space_${hexOf(home)}`);
    expect(await q("select 1 from spaces where id = $1", [shop.id])).toEqual([]);
    expect(await q("select 1 from space_members where space_id = $1", [shop.id])).toEqual([]);
    for (const root of PER_SPACE) {
      expect(existsSync(path.join(dataDir, root, hexOf(shop.id))), root).toBe(false);
      expect(existsSync(path.join(dataDir, root, hexOf(home))), root).toBe(true);
    }
    expect(existsSync(path.join(dataDir, "runs", runId))).toBe(false);
    expect((await web.listSpaces()).map((s) => s.name)).toEqual(["Home"]);
    // Its requests are refused now, as for any space that is not there.
    state.setActiveSpaceId(shop.id);
    await expect(web.listThreads()).rejects.toMatchObject({ code: "space_forbidden" });
    state.setActiveSpaceId(home);
    expect(Array.isArray(await web.listThreads())).toBe(true);
    // Gone already: not found.
    await expect(web.deleteSpace(shop.id, { confirm: "sudo delete Shop", password: OWNER.password })).rejects.toMatchObject({
      status: 404,
    });
  });

  it("deleteAccount: the phrase names the current space, and the password is checked", async () => {
    const wrong = await web.deleteAccount({ confirm: "sudo delete home", password: OWNER.password, spaceId: home }).catch((e: unknown) => e);
    expect(wrong).toMatchObject({ status: 400, code: "validation_error" });
    const badPw = await web.deleteAccount({ confirm: "sudo delete Home", password: "nope nope", spaceId: home }).catch((e: unknown) => e);
    expect(badPw).toMatchObject({ status: 403, code: "forbidden" });
    expect(await web.getMe()).toMatchObject({ email: OWNER.email });
  });

  it("deleteAccount: everything goes, the browser is signed out, and setup is needed again", async () => {
    const side = await web.createSpace("Side");
    plantFiles(side.id);
    plantFiles(home);
    writeFileSync(path.join(dataDir, "known_hosts"), "github.com ssh-ed25519 AAAA\n");

    const res = deleteResult.parse(await web.deleteAccount({ confirm: "sudo delete Home", password: OWNER.password, spaceId: home }));
    expect(res.leftovers).toEqual([]);

    expect(await schemas()).toEqual([]);
    for (const t of ["user", "session", "account", "verification", "bootstrap", "spaces", "space_members", "invitations"])
      expect(await count(t), t).toBe(0);
    for (const root of [...PER_SPACE, "runs"]) {
      const dir = path.join(dataDir, root);
      expect(existsSync(dir) ? readdirSync(dir) : [], root).toEqual([]);
    }
    expect(existsSync(path.join(dataDir, "known_hosts"))).toBe(false);

    // Signed out, and the install is a fresh one: onboarding runs from the start.
    expect(await web.getMe()).toBeNull();
    const status = await web.getSetupStatus();
    expect(status.needed).toBe(true);
    const again = await web.runSetup({ name: "Bea", email: "bea@test.invalid", password: "another good one", spaceName: "Fresh" });
    expect(again.user.email).toBe("bea@test.invalid");
    state.setActiveSpaceId(again.spaceId);
    expect((await web.listSpaces()).map((s) => s.name)).toEqual(["Fresh"]);
    // The old password opens nothing.
    await web.signOut();
    await expect(web.signIn({ email: OWNER.email, password: OWNER.password })).rejects.toMatchObject({ status: 401 });
  });
});
