import { randomUUID } from "node:crypto";
import { chmod, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { SpaceRef } from "@polvo/kernel";
import { testSpace } from "@polvo/kernel/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DeployRejected, PagesError, prunable, type PagesRepo, type PublishBinding } from "../src/index.js";
import { createTestPages, type TestPages } from "../src/testing.js";
import { checkoutWithSite, openDb, removeDir, siteFiles } from "./helpers.js";

type Backend = { name: string; setup(): Promise<{ repo?: PagesRepo; space(): Promise<SpaceRef>; close(): Promise<void> } | null> };

const backends: Backend[] = [
  { name: "memory", setup: () => Promise.resolve({ space: () => Promise.resolve(testSpace()), close: () => Promise.resolve() }) },
  { name: "postgres", setup: openDb },
];

for (const backend of backends) {
  describe(`pages service (${backend.name})`, () => {
    let env: Awaited<ReturnType<Backend["setup"]>>;
    let pages: TestPages;
    let space: SpaceRef;
    const checkouts: string[] = [];

    beforeAll(async () => {
      env = await backend.setup();
      if (!env) return;
      space = await env.space();
      pages = await createTestPages({ ...(env.repo ? { repo: env.repo } : {}), spaces: [space] });
    });
    afterAll(async () => {
      for (const c of checkouts) await removeDir(c);
      await pages?.cleanup();
      await env?.close();
    });

    const skip = () => !env;

    async function deploy(name: string, marker: string) {
      const dir = await checkoutWithSite(siteFiles(marker));
      checkouts.push(dir);
      return pages.service.deploy(space, { name, source: { kind: "directory", base: dir, dir: ".polvo/out/site" } });
    }

    async function publish(name: string, version?: number) {
      const asked = await pages.service.describePublish(space, { name, ...(version ? { version } : {}) });
      if ("blocked" in asked) throw new Error(asked.blocked);
      return pages.service.publish(space, asked.binding);
    }

    it.skipIf(!(process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL) &&backend.name === "postgres")("deploys immutable versions with a preview link", async () => {
      if (skip()) return;
      const a = await deploy("hello", "v1");
      const b = await deploy("hello", "v2");
      expect([a.deployment.version, b.deployment.version]).toEqual([1, 2]);
      expect(a.page.status).toBe("draft");
      expect(a.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:4430\/_p\/[0-9a-f]{80}\/$/);
      expect(a.deployment.checksum).not.toBe(b.deployment.checksum);
      // On disk: read-only, and a write is refused.
      const key = { spaceId: space.id, pageId: a.page.id, deploymentId: a.deployment.id };
      const file = join(pages.dir, `spaces/${space.id.replaceAll("-", "")}/${a.page.id}/deploys/${a.deployment.id}/index.html`);
      expect((await readFile(file, "utf8")).includes("Hello v1")).toBe(true);
      await expect(writeFile(file, "changed")).rejects.toThrow();
      expect(await pages.service.store.checksum(key)).toBe(a.deployment.checksum);
      // Preview resolves to the exact deployment.
      const token = a.previewUrl.split("/_p/")[1]!.replace("/", "");
      expect(await pages.service.resolvePreview(token)).toEqual({ spaceId: space.id, pageId: a.page.id, deploymentId: a.deployment.id });
    });

    it.skipIf(!(process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL) &&backend.name === "postgres")("refuses invalid output and writes nothing", async () => {
      if (skip()) return;
      const before = await pages.service.list(space);
      const dir = await checkoutWithSite({ ...siteFiles(), "evil.html": `<html><body><iframe src="x"></iframe></body></html>` });
      checkouts.push(dir);
      await expect(pages.service.deploy(space, { name: "bad-page", source: { kind: "directory", base: dir, dir: ".polvo/out/site" } })).rejects.toThrow(
        DeployRejected,
      );
      expect(await pages.service.list(space)).toEqual(before);
      expect(await readdir(join(pages.dir, "staging"))).toEqual([]);
      await expect(pages.service.deploy(space, { name: "Bad Name", source: { kind: "directory", base: dir, dir: "x" } })).rejects.toThrow(PagesError);
    });

    it.skipIf(!(process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL) &&backend.name === "postgres")("publishes, rolls back and unpublishes by moving the pointer", async () => {
      if (skip()) return;
      const v1 = await deploy("roll", "v1");
      const v2 = await deploy("roll", "v2");
      const key = { spaceId: space.id, pageId: v1.page.id };

      const first = await pages.service.describePublish(space, { name: "roll" });
      if ("blocked" in first) throw new Error(first.blocked);
      expect(first.action).toBe("Publish page");
      expect(first.details?.map((d) => d.label)).toEqual(["Page", "Address", "Version", "Size", "Who can see it"]);
      expect((first.binding as PublishBinding).deploymentId).toBe(v2.deployment.id);
      const live = await pages.service.publish(space, first.binding);
      expect(live.liveUrl).toBe(`http://127.0.0.1:4430/${space.slug}/roll/`);
      expect(await pages.service.store.current(key)).toBe(v2.deployment.id);

      const again = await pages.service.describePublish(space, { name: "roll", version: 2 });
      expect(again).toEqual({ blocked: `Version 2 of "roll" is already live.` });

      const back = await pages.service.describePublish(space, { name: "roll", version: 1 });
      if ("blocked" in back) throw new Error(back.blocked);
      expect(back.action).toBe("Restore page version");
      await pages.service.publish(space, back.binding);
      expect(await pages.service.store.current(key)).toBe(v1.deployment.id);
      const view = await pages.service.get(space, "roll");
      expect(view.page.liveVersion).toBe(1);
      expect(view.deployments.map((d) => [d.version, d.live])).toEqual([
        [2, false],
        [1, true],
      ]);

      const off = await pages.service.unpublish(space, "roll");
      expect(off.status).toBe("unpublished");
      expect(off.liveUrl).toBeNull();
      expect(await pages.service.store.current(key)).toBeNull();
      expect((await pages.service.get(space, "roll")).deployments).toHaveLength(2);
    });

    it.skipIf(!(process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL) &&backend.name === "postgres")("acts on the approved binding only", async () => {
      if (skip()) return;
      const v1 = await deploy("bound", "v1");
      const asked = await pages.service.describePublish(space, { name: "bound" });
      if ("blocked" in asked) throw new Error(asked.blocked);
      const b = asked.binding as PublishBinding;
      await expect(pages.service.publish(space, { ...b, checksum: "0".repeat(64) })).rejects.toThrow(/not the one that was approved/);
      await expect(pages.service.publish(space, { ...b, deploymentId: randomUUID() })).rejects.toThrow(PagesError);
      await expect(pages.service.publish(space, { nope: true })).rejects.toThrow(PagesError);
      // Bytes changed on disk after approval: refused.
      const dir = join(pages.dir, `spaces/${space.id.replaceAll("-", "")}/${v1.page.id}/deploys/${v1.deployment.id}`);
      await chmod(dir, 0o755);
      await chmod(join(dir, "index.html"), 0o644);
      await writeFile(join(dir, "index.html"), "tampered");
      await expect(pages.service.publish(space, b)).rejects.toThrow(/changed on disk/);
      expect((await pages.service.get(space, "bound")).page.status).toBe("draft");
    });

    it.skipIf(!(process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL) &&backend.name === "postgres")("allocates distinct versions under concurrent deploys", async () => {
      if (skip()) return;
      const results = await Promise.all(Array.from({ length: 6 }, (_, i) => deploy("busy", `c${i}`)));
      expect(results.map((r) => r.deployment.version).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
      const ids = await pages.service.store.listDeploys({ spaceId: space.id, pageId: results[0]!.page.id });
      expect(ids.sort()).toEqual(results.map((r) => r.deployment.id).sort());
    });

    it.skipIf(!(process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL) &&backend.name === "postgres")("keeps the pointer and the database in step under concurrent publishes", async () => {
      if (skip()) return;
      const deps = [await deploy("race", "r1"), await deploy("race", "r2"), await deploy("race", "r3")];
      const bindings = [];
      for (const v of [1, 2, 3]) {
        const asked = await pages.service.describePublish(space, { name: "race", version: v });
        if ("blocked" in asked) throw new Error(asked.blocked);
        bindings.push(asked.binding);
      }
      await Promise.all([...bindings, ...bindings].map((b) => pages.service.publish(space, b)));
      const view = await pages.service.get(space, "race");
      const liveId = view.deployments.find((d) => d.live)!.id;
      expect(await pages.service.store.current({ spaceId: space.id, pageId: deps[0]!.page.id })).toBe(liveId);
    });

    it.skipIf(!(process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL) &&backend.name === "postgres")("reconcile makes the links match the database", async () => {
      if (skip()) return;
      const v1 = await deploy("recon", "v1");
      await publish("recon");
      const key = { spaceId: space.id, pageId: v1.page.id };
      await pages.service.store.setCurrent(key, null);
      const { fixed } = await pages.service.reconcile([space]);
      expect(fixed).toBeGreaterThanOrEqual(1);
      expect(await pages.service.store.current(key)).toBe(v1.deployment.id);
    });

    it.skipIf(!(process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL) &&backend.name === "postgres")("issues fresh previews and deletes pages", async () => {
      if (skip()) return;
      const v1 = await deploy("prev", "v1");
      const old = v1.previewUrl.split("/_p/")[1]!.replace("/", "");
      const fresh = await pages.service.issuePreview(space, "prev", 1);
      const token = fresh.previewUrl.split("/_p/")[1]!.replace("/", "");
      expect(await pages.service.resolvePreview(old)).toBeNull();
      expect(await pages.service.resolvePreview(token)).not.toBeNull();
      await pages.service.remove(space, "prev");
      expect(await pages.service.resolvePreview(token)).toBeNull();
      await expect(pages.service.get(space, "prev")).rejects.toThrow(/no page called/);
    });
  });
}

describe("preview expiry and pruning rules", () => {
  it("expires previews after the TTL", async () => {
    let now = new Date("2026-11-10T10:00:00Z");
    const space = testSpace();
    const pages = await createTestPages({ spaces: [space], previewTtlMs: 60_000, now: () => now });
    const dir = await checkoutWithSite();
    try {
      const r = await pages.service.deploy(space, { name: "ttl", source: { kind: "directory", base: dir, dir: ".polvo/out/site" } });
      const token = r.previewUrl.split("/_p/")[1]!.replace("/", "");
      expect(await pages.service.resolvePreview(token)).not.toBeNull();
      now = new Date(now.getTime() + 61_000);
      expect(await pages.service.resolvePreview(token)).toBeNull();
      expect((await pages.service.get(space, "ttl")).deployments[0]!.previewExpiresAt).toBeNull();
    } finally {
      await removeDir(dir);
      await pages.cleanup();
    }
  });

  it("names what it would prune and never the live or recent ones", () => {
    const now = new Date("2026-11-10T00:00:00Z");
    const old = new Date("2026-01-01T00:00:00Z");
    const deps = Array.from({ length: 14 }, (_, i) => ({ id: `d${i + 1}`, version: i + 1, createdAt: old, previewExpiresAt: null }));
    expect(prunable(deps, "d2", undefined, now)).toEqual(["d1", "d3", "d4"]);
    expect(prunable(deps.map((d) => ({ ...d, createdAt: now })), null, undefined, now)).toEqual([]);
  });
});
