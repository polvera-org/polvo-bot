/**
 * The pages service: deploy (PAGE-1..3, PAGE-10), describe and publish (PAGE-4..6), unpublish
 * and delete (PAGE-9), and the lookups the file server needs. Tools, routes and the server are
 * thin layers over it. It never decides on approval: `describePublish` builds the card and the
 * binding, the engine's tool pipeline stores the approval, and `publish` acts on an approved
 * binding only (the ref-a rule from `publish.ts`: the card describes, execution does only what
 * the card showed).
 */
import type { ConfirmRequest, EventBus, Logger, SpaceRef } from "@polvo/kernel";

import { DeployRejected, PagesError } from "./errors.js";
import { DEFAULT_LIMITS, type DeployLimits } from "./limits.js";
import type { DeploymentRow, PageOps, PageRow, PagesRepo, SpaceResolver } from "./repo.js";
import { readDirectory } from "./sources.js";
import type { DeployStore } from "./store.js";
import { readTar, type ByteSource, type TreeEntry } from "./tar.js";
import { createUnavailableTarget, type PageRef, type PublishTarget, type TargetKind } from "./target.js";
import {
  DEFAULT_PREVIEW_TTL_MS,
  hashToken,
  newPreviewToken,
  previewTokenSpace,
} from "./tokens.js";
import { validateEntries } from "./validate.js";

/** `pages.name`: what the database allows. */
export const PAGE_NAME_RE = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;
/** Where `polvo-site build` writes, relative to the checkout. */
export const DEFAULT_BUILD_DIR = ".polvo/out/site";

export interface PageView {
  id: string;
  name: string;
  title: string;
  status: "draft" | "live" | "unpublished";
  target: TargetKind;
  liveVersion: number | null;
  latestVersion: number | null;
  /** Set when the page is live. Built by the server, never by a client. */
  liveUrl: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeploymentView {
  id: string;
  version: number;
  checksum: string;
  sizeBytes: number;
  fileCount: number;
  live: boolean;
  createdAt: string;
  publishedAt: string | null;
  /** When the current preview link stops working; null when there is none. */
  previewExpiresAt: string | null;
  /** The run that deployed it, so a caller can say which agent made it. Null: not known. */
  runId: string | null;
}

export interface DeployResult {
  page: PageView;
  deployment: DeploymentView;
  previewUrl: string;
  previewExpiresAt: string;
  /** Advisory accessibility findings. */
  warnings: string[];
}

export type DeploySource =
  | { kind: "directory"; base: string; dir: string }
  | { kind: "archive"; stream: ByteSource };

/** What an approval binds: exactly this deployment, with these bytes, of this page. */
export interface PublishBinding {
  kind: "publish";
  pageId: string;
  name: string;
  deploymentId: string;
  version: number;
  checksum: string;
}

export interface PagesServiceDeps {
  repo: PagesRepo;
  store: DeployStore;
  spaces: SpaceResolver;
  /** The local target. `domain` and `external` are declared and refuse. */
  target: PublishTarget;
  limits?: DeployLimits;
  previewTtlMs?: number;
  log?: Logger;
  now?: () => Date;
}

export interface PagesService {
  readonly store: DeployStore;
  /** Creates the store folders and clears staging leftovers. */
  init(): Promise<void>;
  /** Kernel events, for `page.changed`. Set by the host contribution at load. */
  attachEvents(events: EventBus): void;
  /** Makes every page's `current` link match the database (the database wins). */
  reconcile(spaces: readonly SpaceRef[]): Promise<{ fixed: number }>;
  deploy(
    space: SpaceRef,
    input: { name: string; title?: string; source: DeploySource; runId?: string | null; sessionId?: string | null; containsSecret?: (text: string, ext: string) => boolean; signal?: AbortSignal },
  ): Promise<DeployResult>;
  describePublish(space: SpaceRef, input: { name: string; version?: number }): Promise<ConfirmRequest | { blocked: string }>;
  publish(space: SpaceRef, binding: unknown): Promise<{ page: PageView; deployment: DeploymentView; liveUrl: string }>;
  unpublish(space: SpaceRef, name: string): Promise<PageView>;
  remove(space: SpaceRef, name: string): Promise<void>;
  list(space: SpaceRef): Promise<PageView[]>;
  get(space: SpaceRef, name: string): Promise<{ page: PageView; deployments: DeploymentView[] }>;
  /** A new preview link for one deployment; the previous one stops working. */
  issuePreview(space: SpaceRef, name: string, version: number): Promise<{ previewUrl: string; previewExpiresAt: string }>;
  /** For the file server: the live page at `/<slug>/<name>/`, or null. */
  resolveLive(slug: string, name: string): Promise<{ space: SpaceRef; pageId: string; deploymentId: string } | null>;
  /** For the file server: the deployment a preview token opens, or null (unknown or expired). */
  resolvePreview(token: string): Promise<{ spaceId: string; pageId: string; deploymentId: string } | null>;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function parseBinding(value: unknown): PublishBinding {
  const b = value as Partial<PublishBinding> | null;
  const ok =
    b !== null &&
    typeof b === "object" &&
    b.kind === "publish" &&
    typeof b.pageId === "string" &&
    typeof b.name === "string" &&
    typeof b.deploymentId === "string" &&
    typeof b.checksum === "string" &&
    typeof b.version === "number";
  if (!ok) throw new PagesError("invalid", "The approval does not describe a page publish.");
  return b as PublishBinding;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function createPagesService(deps: PagesServiceDeps): PagesService {
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const previewTtlMs = deps.previewTtlMs ?? DEFAULT_PREVIEW_TTL_MS;
  const now = deps.now ?? (() => new Date());
  const targets: Record<TargetKind, PublishTarget> = {
    local: deps.target,
    domain: createUnavailableTarget("domain"),
    external: createUnavailableTarget("external"),
  };
  let events: EventBus | null = null;

  const targetOf = (page: PageRow): PublishTarget => targets[(page.targetKind as TargetKind) ?? "local"] ?? deps.target;
  const refOf = (space: SpaceRef, page: PageRow): PageRef => ({ spaceId: space.id, spaceSlug: space.slug, pageId: page.id, name: page.name });
  const changed = (space: SpaceRef, pageId: string) => events?.emit("page.changed", { spaceId: space.id, pageId });

  async function pageView(space: SpaceRef, page: PageRow, ops: PageOps): Promise<PageView> {
    const deployments = await ops.listDeployments(page.id);
    const live = deployments.find((d) => d.id === page.liveDeploymentId) ?? null;
    const target = targetOf(page);
    return {
      id: page.id,
      name: page.name,
      title: page.title,
      status: page.status as PageView["status"],
      target: target.kind,
      liveVersion: live?.version ?? null,
      latestVersion: deployments[0]?.version ?? null,
      liveUrl: page.status === "live" && target.available ? target.liveUrl(refOf(space, page)) : null,
      publishedAt: iso(page.publishedAt),
      createdAt: page.createdAt.toISOString(),
      updatedAt: page.updatedAt.toISOString(),
    };
  }

  function deploymentView(page: PageRow, d: DeploymentRow): DeploymentView {
    const previewLive = d.previewTokenHash !== null && d.previewExpiresAt !== null && d.previewExpiresAt > now();
    return {
      id: d.id,
      version: d.version,
      checksum: d.checksum,
      sizeBytes: d.sizeBytes,
      fileCount: d.fileCount,
      live: page.liveDeploymentId === d.id,
      createdAt: d.createdAt.toISOString(),
      publishedAt: iso(d.publishedAt),
      previewExpiresAt: previewLive ? iso(d.previewExpiresAt) : null,
      runId: d.createdByRunId,
    };
  }

  async function requirePage(ops: PageOps, name: string): Promise<PageRow> {
    const page = PAGE_NAME_RE.test(name) ? await ops.getPageByName(name) : null;
    if (!page) throw new PagesError("not_found", `There is no page called "${name}".`);
    return page;
  }

  async function newPreview(space: SpaceRef, ops: PageOps, page: PageRow, deploymentId: string) {
    const token = newPreviewToken(space.id);
    const expiresAt = new Date(now().getTime() + previewTtlMs);
    await ops.setPreview(deploymentId, hashToken(token), expiresAt);
    return { previewUrl: deps.target.previewUrl(refOf(space, page), token), previewExpiresAt: expiresAt.toISOString() };
  }

  function entriesOf(source: DeploySource, signal?: AbortSignal): AsyncIterable<TreeEntry> {
    return source.kind === "directory" ? readDirectory(source.base, source.dir, limits, signal) : readTar(source.stream, limits, signal);
  }

  return {
    store: deps.store,

    async init() {
      await deps.store.init();
      const cleared = await deps.store.cleanStaging();
      if (cleared > 0) deps.log?.info({ count: cleared }, "pages: removed staging leftovers");
    },

    attachEvents(bus) {
      events = bus;
    },

    async reconcile(spaces) {
      let fixed = 0;
      for (const space of spaces) {
        const pages = await deps.repo.read(space, (ops) => ops.listPages());
        for (const page of pages) {
          const key = { spaceId: space.id, pageId: page.id };
          const want = page.status === "live" ? page.liveDeploymentId : null;
          const have = await deps.store.current(key);
          if (have === want) continue;
          try {
            await deps.store.setCurrent(key, want);
            fixed++;
          } catch (err) {
            deps.log?.error({ pageId: page.id, err }, "pages: reconcile failed");
          }
        }
      }
      return { fixed };
    },

    async deploy(space, input) {
      if (!PAGE_NAME_RE.test(input.name)) {
        throw new PagesError(
          "invalid",
          `"${input.name}" is not a valid page name: 2 to 32 characters, lowercase letters, digits and hyphens, starting with a letter.`,
        );
      }
      const title = input.title?.trim();
      if (title !== undefined && (title.length === 0 || title.length > 120)) {
        throw new PagesError("invalid", "The title must be 1 to 120 characters.");
      }

      // 1. Read and validate into staging, outside any lock or transaction.
      const staging = await deps.store.stage();
      try {
        const validated = await validateEntries(entriesOf(input.source, input.signal), staging.sink, {
          limits,
          ...(input.containsSecret ? { containsSecret: input.containsSecret } : {}),
        });

        // 2. Record it and move it into place under the page lock, in one transaction.
        const result = await deps.repo.locked(space, input.name, async (ops) => {
          let page = await ops.getPageByName(input.name);
          if (!page) {
            page = await ops.createPage({ name: input.name, title: title ?? input.name, sessionId: input.sessionId ?? null });
          } else if (title && title !== page.title) {
            page = (await ops.updateTitle(page.id, title)) ?? page;
          }
          const row = await ops.createDeployment({
            pageId: page.id,
            checksum: validated.checksum,
            sizeBytes: validated.sizeBytes,
            fileCount: validated.fileCount,
            createdByRunId: input.runId ?? null,
          });
          const preview = await newPreview(space, ops, page, row.id);
          // Last: a failure here rolls the rows back; a commit failure after it leaves an
          // orphan directory with no row, which nothing serves.
          await deps.store.commit(staging, { spaceId: space.id, pageId: page.id, deploymentId: row.id });
          const fresh = (await ops.getDeployment(row.id)) ?? row;
          return {
            page: await pageView(space, page, ops),
            deployment: deploymentView(page, fresh),
            ...preview,
            warnings: validated.warnings.map((w) => w.message),
          };
        });
        changed(space, result.page.id);
        return result;
      } catch (err) {
        await staging.discard().catch(() => undefined); // ignore: the deploy's error is thrown; staging leftovers are swept at init
        if (err instanceof DeployRejected) deps.log?.info({ name: input.name, issues: err.issues.length }, "pages: deploy rejected");
        throw err;
      }
    },

    async describePublish(space, input) {
      return deps.repo.read(space, async (ops) => {
        const page = PAGE_NAME_RE.test(input.name) ? await ops.getPageByName(input.name) : null;
        if (!page) return { blocked: `There is no page called "${input.name}". Deploy it first with page_deploy.` };
        const target = targetOf(page);
        if (!target.available) return { blocked: `Publishing to a ${target.kind} target is not available in this version.` };
        const deployments = await ops.listDeployments(page.id);
        const dep = input.version === undefined ? deployments[0] : deployments.find((d) => d.version === input.version);
        if (!dep) {
          return {
            blocked:
              input.version === undefined
                ? `"${page.name}" has no deployed version yet. Deploy it first with page_deploy.`
                : `"${page.name}" has no version ${input.version}.`,
          };
        }
        if (dep.status !== "ready") return { blocked: `Version ${dep.version} of "${page.name}" was pruned and can't go live.` };
        if (page.status === "live" && page.liveDeploymentId === dep.id) {
          return { blocked: `Version ${dep.version} of "${page.name}" is already live.` };
        }
        const live = deployments.find((d) => d.id === page.liveDeploymentId && page.status === "live") ?? null;
        const url = target.liveUrl(refOf(space, page));
        const size = `${formatSize(dep.sizeBytes)}, ${dep.fileCount} file${dep.fileCount === 1 ? "" : "s"}`;
        const details = [
          { label: "Page", value: page.title === page.name ? page.name : `${page.title} (${page.name})` },
          { label: "Address", value: url },
          { label: "Version", value: live ? `${dep.version} (replaces ${live.version})` : `${dep.version}` },
          { label: "Size", value: size },
          { label: "Who can see it", value: "Only you, signed in to polvo, on your network." },
        ];
        const rollback = live !== null && dep.version < live.version;
        const action = rollback ? "Restore page version" : live ? "Update page" : "Publish page";
        const summary = rollback
          ? `Restore version ${dep.version} of ${page.name} at ${url}. Version ${live.version} stays saved.`
          : live
            ? `Version ${dep.version} of ${page.name} replaces version ${live.version} at ${url}.`
            : `Version ${dep.version} of ${page.name} goes live at ${url}, visible only to you.`;
        const binding: PublishBinding = {
          kind: "publish",
          pageId: page.id,
          name: page.name,
          deploymentId: dep.id,
          version: dep.version,
          checksum: dep.checksum,
        };
        return { action, summary, details, binding };
      });
    },

    async publish(space, raw) {
      const binding = parseBinding(raw);
      const result = await deps.repo.locked(space, binding.name, async (ops) => {
        const page = await ops.getPage(binding.pageId);
        if (!page || page.name !== binding.name) throw new PagesError("not_found", `The page "${binding.name}" no longer exists.`);
        const dep = await ops.getDeployment(binding.deploymentId);
        if (!dep || dep.pageId !== page.id) throw new PagesError("not_found", `Version ${binding.version} of "${page.name}" no longer exists.`);
        if (dep.status !== "ready") throw new PagesError("conflict", `Version ${dep.version} of "${page.name}" was pruned.`);
        if (dep.checksum !== binding.checksum) throw new PagesError("conflict", "That version is not the one that was approved.");
        const key = { spaceId: space.id, pageId: page.id, deploymentId: dep.id };
        if (!(await deps.store.hasDeploy(key))) throw new PagesError("conflict", `Version ${dep.version} is missing from the store.`);
        if ((await deps.store.checksum(key)) !== binding.checksum) {
          throw new PagesError("conflict", `Version ${dep.version} changed on disk since it was approved. It was not published.`);
        }
        const target = targetOf(page);
        const updated = await ops.setLive(page.id, dep.id);
        if (!updated) throw new PagesError("conflict", `Version ${dep.version} can't go live.`);
        // Inside the transaction: a failed switch rolls the row back.
        await target.activate(refOf(space, updated), { deploymentId: dep.id, version: dep.version, checksum: dep.checksum });
        const fresh = (await ops.getDeployment(dep.id)) ?? dep;
        return {
          page: await pageView(space, updated, ops),
          deployment: deploymentView(updated, fresh),
          liveUrl: target.liveUrl(refOf(space, updated)),
        };
      });
      changed(space, result.page.id);
      return result;
    },

    async unpublish(space, name) {
      const view = await deps.repo.locked(space, name, async (ops) => {
        const page = await requirePage(ops, name);
        const updated = (await ops.unpublish(page.id)) ?? page;
        await targetOf(page).deactivate(refOf(space, page));
        return pageView(space, updated, ops);
      });
      changed(space, view.id);
      return view;
    },

    async remove(space, name) {
      const id = await deps.repo.locked(space, name, async (ops) => {
        const page = await requirePage(ops, name);
        await ops.deletePage(page.id);
        await targetOf(page).deactivate(refOf(space, page));
        return page.id;
      });
      await deps.store.removePage({ spaceId: space.id, pageId: id });
      changed(space, id);
    },

    list: (space) =>
      deps.repo.read(space, async (ops) => {
        const pages = await ops.listPages();
        const out: PageView[] = [];
        for (const p of pages) out.push(await pageView(space, p, ops));
        return out;
      }),

    get: (space, name) =>
      deps.repo.read(space, async (ops) => {
        const page = await requirePage(ops, name);
        const deployments = await ops.listDeployments(page.id);
        return { page: await pageView(space, page, ops), deployments: deployments.map((d) => deploymentView(page, d)) };
      }),

    issuePreview: (space, name, version) =>
      deps.repo.locked(space, name, async (ops) => {
        const page = await requirePage(ops, name);
        const dep = await ops.getDeploymentByVersion(page.id, version);
        if (!dep) throw new PagesError("not_found", `"${name}" has no version ${version}.`);
        if (dep.status !== "ready") throw new PagesError("conflict", `Version ${version} was pruned.`);
        return newPreview(space, ops, page, dep.id);
      }),

    async resolveLive(slug, name) {
      if (!PAGE_NAME_RE.test(name)) return null;
      const space = await deps.spaces.bySlug(slug);
      if (!space) return null;
      const page = await deps.repo.read(space, (ops) => ops.getPageByName(name));
      if (!page || page.status !== "live" || !page.liveDeploymentId) return null;
      return { space, pageId: page.id, deploymentId: page.liveDeploymentId };
    },

    async resolvePreview(token) {
      const spaceId = previewTokenSpace(token);
      if (!spaceId) return null;
      const space = await deps.spaces.byId(spaceId);
      if (!space) return null;
      const dep = await deps.repo.read(space, (ops) => ops.getDeploymentByPreviewHash(hashToken(token)));
      if (!dep || dep.status !== "ready" || !dep.previewExpiresAt || dep.previewExpiresAt <= now()) return null;
      return { spaceId: space.id, pageId: dep.pageId, deploymentId: dep.id };
    },
  };
}
