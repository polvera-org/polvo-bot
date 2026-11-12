import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { closePool, createPool, destroySpace, landlordQ, migrateLandlord, provisionSpace, user, withLandlordDb } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import { createDbPagesRepo, type PagesRepo } from "../src/index.js";
import { skipOrFail, testDbRequired } from "../../../vitest.shared.js";

export const INDEX_HTML =
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<title>Hello</title><link rel="stylesheet" href="./assets/site-abc123.css"></head><body><main><h1>Hello</h1><img src="./assets/dot.png" alt="A dot"></main></body></html>\n`;

/** A 1x1 PNG. */
export const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f4e0a20000000049454e44ae426082",
  "hex",
);

/** A small valid site: page, stylesheet, image, nested page. */
export function siteFiles(marker = "v1"): Record<string, string | Buffer> {
  return {
    "index.html": INDEX_HTML.replace("<h1>Hello</h1>", `<h1>Hello ${marker}</h1>`),
    "about/index.html": INDEX_HTML.replace("./assets", "../assets").replace("./assets", "../assets").replace("Hello", "About"),
    "assets/site-abc123.css": `body { color: #111; } /* ${marker} */\n`,
    "assets/dot.png": PNG,
    "404.html": INDEX_HTML.replace("Hello", "Not found"),
  };
}

export async function tempDir(prefix = "pages-test-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

/** Writes files under `root/rel`. */
export async function writeTree(root: string, files: Record<string, string | Buffer>): Promise<void> {
  for (const [path, data] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), data);
  }
}

/** A fake checkout with a build output at `.polvo/out/site`. */
export async function checkoutWithSite(files = siteFiles()): Promise<string> {
  const dir = await tempDir("checkout-");
  await writeTree(join(dir, ".polvo/out/site"), files);
  return dir;
}

export const toEntries = (files: Record<string, string | Buffer>) =>
  Object.entries(files).map(([path, data]) => ({ path, data: typeof data === "string" ? Buffer.from(data) : data }));

export async function* chunks(buf: Buffer, size = 4096): AsyncGenerator<Buffer> {
  for (let i = 0; i < buf.length; i += size) yield await Promise.resolve(buf.subarray(i, i + size));
}

export const removeDir = (dir: string) => rm(dir, { recursive: true, force: true });

// --- Postgres -----------------------------------------------------------------------------

export const DB_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;
export const SKIP_MESSAGE =
  "Postgres not reachable: set TEST_DATABASE_URL (e.g. postgres://polvo:polvo@127.0.0.1:5440/polvo_pages). Pages database tests skipped.";
/** The Postgres cases skip: no test database, and `POLVO_REQUIRE_TEST_DB` is not set. */
export const DB_SKIPPED = !DB_URL && !testDbRequired();

/**
 * Postgres for tests: `TEST_DATABASE_URL` only, never the `polvo` database. `null` (skip) when it
 * is not set, or a throw with `POLVO_REQUIRE_TEST_DB=1`; an unreachable database fails here.
 */
export async function openDb(): Promise<{ repo: PagesRepo; space(): Promise<SpaceRef>; close(): Promise<void> } | null> {
  if (!DB_URL) {
    skipOrFail(SKIP_MESSAGE);
    return null;
  }
  if (new URL(DB_URL).pathname.slice(1) === "polvo") throw new Error("TEST_DATABASE_URL must not be the polvo database");
  await closePool();
  createPool(DB_URL, { max: 6 });
  await migrateLandlord();
  const spaces: string[] = [];
  const users: string[] = [];
  return {
    repo: createDbPagesRepo(),
    async space() {
      const userId = `test_${randomUUID()}`;
      await withLandlordDb((db) => db.insert(user).values({ id: userId, name: "Test", email: `${userId}@test.invalid` }));
      users.push(userId);
      const s = await provisionSpace({ name: "Pages test", slug: `pages-${randomBytes(5).toString("hex")}`, ownerUserId: userId });
      spaces.push(s.id);
      return { id: s.id, schemaName: s.schemaName, slug: s.slug, timezone: s.timezone };
    },
    async close() {
      for (const id of spaces) await destroySpace(id).catch(() => undefined);
      for (const id of users) await landlordQ(`DELETE FROM "user" WHERE id = $1`, [id]).catch(() => undefined);
      await closePool();
    },
  };
}
