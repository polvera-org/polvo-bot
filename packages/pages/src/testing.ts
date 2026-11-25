/**
 * `@polvo/pages/testing`: an in-memory page repository and space resolver, and a one-call
 * service over a temporary deploy store, for this package's tests and for `apps/api` tests that
 * should not need Postgres. Same behaviour as the Postgres repo: versions per page, the
 * `pages_live_check` invariant, locked sections that roll back on a throw.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SpaceRef } from "@polvo/kernel";

import { removeAbs } from "./fsafe.js";
import { keyedMutex, type DeploymentRow, type PageOps, type PageRow, type PagesRepo, type SpaceResolver } from "./repo.js";
import { createPagesService, type PagesService, type PagesServiceDeps } from "./service.js";
import { createDeployStore } from "./store.js";
import { createLocalTarget } from "./target.js";

interface SpaceData {
  pages: Map<string, PageRow>;
  deployments: Map<string, DeploymentRow>;
}

export interface MemoryPagesRepo extends PagesRepo {
  /** Rows by space id, for assertions. */
  data(spaceId: string): { pages: PageRow[]; deployments: DeploymentRow[] };
}

export function createMemoryPagesRepo(): MemoryPagesRepo {
  const spaces = new Map<string, SpaceData>();
  const mutex = keyedMutex();
  const dataOf = (id: string) => {
    let d = spaces.get(id);
    if (!d) {
      d = { pages: new Map(), deployments: new Map() };
      spaces.set(id, d);
    }
    return d;
  };

  function ops(d: SpaceData): PageOps {
    const now = () => new Date();
    const byPage = (pageId: string) => [...d.deployments.values()].filter((x) => x.pageId === pageId).sort((a, b) => b.version - a.version);
    return {
      listPages: () => Promise.resolve([...d.pages.values()].sort((a, b) => a.name.localeCompare(b.name))),
      getPage: (id) => Promise.resolve(d.pages.get(id) ?? null),
      getPageByName: (name) => Promise.resolve([...d.pages.values()].find((p) => p.name === name) ?? null),
      createPage(input) {
        if ([...d.pages.values()].some((p) => p.name === input.name)) return Promise.reject(new Error("duplicate page name"));
        const row: PageRow = {
          id: randomUUID(),
          name: input.name,
          title: input.title,
          status: "draft",
          liveDeploymentId: null,
          workspaceId: null,
          sessionId: input.sessionId ?? null,
          targetKind: "local",
          publishedAt: null,
          createdAt: now(),
          updatedAt: now(),
        };
        d.pages.set(row.id, row);
        return Promise.resolve(row);
      },
      updateTitle(id, title) {
        const p = d.pages.get(id);
        if (!p) return Promise.resolve(null);
        const next = { ...p, title, updatedAt: now() };
        d.pages.set(id, next);
        return Promise.resolve(next);
      },
      deletePage(id) {
        for (const [k, v] of d.deployments) if (v.pageId === id) d.deployments.delete(k);
        return Promise.resolve(d.pages.delete(id));
      },
      createDeployment(input) {
        const version = (byPage(input.pageId)[0]?.version ?? 0) + 1;
        const row: DeploymentRow = {
          id: randomUUID(),
          pageId: input.pageId,
          version,
          checksum: input.checksum,
          sizeBytes: input.sizeBytes,
          fileCount: input.fileCount,
          status: "ready",
          previewTokenHash: input.previewTokenHash ?? null,
          previewExpiresAt: input.previewExpiresAt ?? null,
          createdByRunId: input.createdByRunId ?? null,
          publishedAt: null,
          createdAt: now(),
        };
        d.deployments.set(row.id, row);
        return Promise.resolve(row);
      },
      getDeployment: (id) => Promise.resolve(d.deployments.get(id) ?? null),
      getDeploymentByVersion: (pageId, version) => Promise.resolve(byPage(pageId).find((x) => x.version === version) ?? null),
      getDeploymentByPreviewHash: (hash) => Promise.resolve([...d.deployments.values()].find((x) => x.previewTokenHash === hash) ?? null),
      listDeployments: (pageId) => Promise.resolve(byPage(pageId)),
      setPreview(id, hash, expiresAt) {
        const x = d.deployments.get(id);
        if (x) d.deployments.set(id, { ...x, previewTokenHash: hash, previewExpiresAt: expiresAt });
        return Promise.resolve();
      },
      setLive(pageId, deploymentId) {
        const p = d.pages.get(pageId);
        const x = d.deployments.get(deploymentId);
        if (!p || !x || x.pageId !== pageId || x.status !== "ready") return Promise.resolve(null);
        d.deployments.set(x.id, { ...x, publishedAt: now() });
        const next = { ...p, status: "live", liveDeploymentId: deploymentId, publishedAt: now(), updatedAt: now() };
        d.pages.set(pageId, next);
        return Promise.resolve(next);
      },
      unpublish(pageId) {
        const p = d.pages.get(pageId);
        if (!p) return Promise.resolve(null);
        const next = { ...p, status: "unpublished", liveDeploymentId: null, updatedAt: now() };
        d.pages.set(pageId, next);
        return Promise.resolve(next);
      },
    };
  }

  return {
    read: (space, fn) => fn(ops(dataOf(space.id))),
    locked: (space, pageName, fn) =>
      mutex(`${space.id}:${pageName}`, async () => {
        const d = dataOf(space.id);
        const snapshot = { pages: new Map(d.pages), deployments: new Map(d.deployments) };
        try {
          return await fn(ops(d));
        } catch (err) {
          d.pages = snapshot.pages;
          d.deployments = snapshot.deployments;
          throw err;
        }
      }),
    data(spaceId) {
      const d = dataOf(spaceId);
      return { pages: [...d.pages.values()], deployments: [...d.deployments.values()] };
    },
  };
}

export interface MemorySpaceResolver extends SpaceResolver {
  add(space: SpaceRef): void;
}

export function createMemorySpaceResolver(spaces: SpaceRef[] = []): MemorySpaceResolver {
  const all = new Map(spaces.map((s) => [s.id, s]));
  return {
    add: (s) => void all.set(s.id, s),
    bySlug: (slug) => Promise.resolve([...all.values()].find((s) => s.slug === slug) ?? null),
    byId: (id) => Promise.resolve(all.get(id) ?? null),
  };
}

export interface TestPages {
  service: PagesService;
  repo: PagesRepo;
  spaces: MemorySpaceResolver;
  /** The deploy store's root folder. */
  dir: string;
  cleanup(): Promise<void>;
}

/**
 * A service over a fresh temporary store. Memory repo unless `repo` is given; spaces resolve
 * from `spaces` (add more with `spaces.add`).
 */
export async function createTestPages(
  o: { baseUrl?: string; repo?: PagesRepo; spaces?: SpaceRef[] } & Partial<Pick<PagesServiceDeps, "limits" | "previewTtlMs" | "now" | "log">> = {},
): Promise<TestPages> {
  const dir = await mkdtemp(join(tmpdir(), "polvo-pages-"));
  const store = createDeployStore(dir);
  const repo = o.repo ?? createMemoryPagesRepo();
  const spaces = createMemorySpaceResolver(o.spaces ?? []);
  const service = createPagesService({
    repo,
    store,
    spaces,
    target: createLocalTarget(store, { baseUrl: o.baseUrl ?? "http://127.0.0.1:4430" }),
    ...(o.limits ? { limits: o.limits } : {}),
    ...(o.previewTtlMs ? { previewTtlMs: o.previewTtlMs } : {}),
    ...(o.now ? { now: o.now } : {}),
    ...(o.log ? { log: o.log } : {}),
  });
  await service.init();
  return { service, repo, spaces, dir, cleanup: () => removeAbs(dir).catch(() => undefined) }; // ignore: a temp dir; the OS sweeps it
}
