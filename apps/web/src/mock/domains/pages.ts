import {
  pagePublishInput,
  type DeploymentViewDto,
  type PageGetResponse,
  type PageMakerDto,
  type PagePreviewResponse,
  type PagePublishResponse,
  type PageViewDto,
} from "@polvo/shared";

import { PUBLISH_SEEDS, previewDocument } from "../fixtures/pages";
import { conflict, notFound, parse, route, type MockContext } from "../http";
import { APPROVAL_TTL_MS, APPROVALS, type ApprovalRow } from "../player";
import { T, type AgentRow, type PageRow, type SpaceRow, type ThreadRow } from "../types";
import { byNewest, inSpace } from "./util";

/**
 * Pages, answering what `packages/pages` answers (its README, "API routes"): `{ pages }`,
 * `{ page, deployments }`, a preview link, publish that asks first, unpublish, delete.
 *
 * The rows underneath are the stored shape (`PageRow`), the one the chat's mock also writes when
 * a scripted run builds a page. Everything on the wire is built from them here.
 *
 * Differences from the real thing, all on purpose:
 * - `POST /pages/:name/publish` answers 200 where the real one answers 202 for
 *   `needs_approval` (a route has one status here). The body's `status` is what tells them apart.
 * - A preview link is a `blob:` address of a small document built in the browser, so the frame
 *   shows something; the real one is `http://127.0.0.1:4430/_p/<token>/`. It lasts three minutes
 *   instead of seven days, so the renewal can be seen.
 * - A publish that was asked about and approved elsewhere (in a chat) is applied the next time
 *   pages are read, as the real host does when the approval resolves.
 */

/** Where the mock says pages are served. The real base is the pages listener's address. */
const PAGES_ORIGIN = "http://127.0.0.1:4430";
const PREVIEW_TTL_MS = 3 * 60_000;
/** Owner publishes seeded as "asked a while ago" stay open for a day. */
const SEEDED_TTL_MS = 24 * 60 * 60_000;

/** What binds an approval to a version, like the real `PublishBinding`. */
type RequestRow = {
  id: string; // the approval's id
  spaceId: string;
  pageName: string;
  version: number;
  applied: boolean;
};
const REQUESTS = "pagePublishRequests";
const SEEDED = "pageSeeds";

function byName(ctx: MockContext): PageRow {
  const page = inSpace<PageRow>(ctx, T.pages).find((p) => p.name === ctx.params.name);
  if (!page) throw notFound("Page");
  return page;
}

const readyVersions = (page: PageRow) =>
  page.deploys
    .filter((d) => d.status === "ready" && d.version !== null)
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0));

function liveUrlOf(ctx: MockContext, page: PageRow): string {
  const slug = ctx.db.table<SpaceRow>(T.spaces).get(page.spaceId)?.slug ?? page.spaceId;
  return `${PAGES_ORIGIN}/${encodeURIComponent(slug)}/${encodeURIComponent(page.name)}/`;
}

function makerOf(ctx: MockContext, page: PageRow, d: PageRow["deploys"][number]): PageMakerDto | null {
  if (d.createdByKind !== "agent") return null;
  const agent = ctx.db
    .table<AgentRow>(T.agents)
    .find((a) => a.spaceId === page.spaceId && a.slug === d.createdById);
  if (!agent) return null;
  const thread = ctx.db
    .table<ThreadRow>(T.threads)
    .find((t) => t.spaceId === page.spaceId && t.agentId === agent.id);
  return { agentId: agent.id, threadId: d.threadId ?? thread?.id ?? null };
}

function pageView(ctx: MockContext, page: PageRow): PageViewDto {
  const versions = readyVersions(page);
  const live = page.status === "live" && page.liveVersion !== null;
  const newest = versions[0];
  return {
    id: page.id,
    name: page.name,
    title: page.title,
    status: page.status,
    target: page.target.kind,
    liveVersion: live ? page.liveVersion : null,
    latestVersion: newest?.version ?? null,
    liveUrl: live ? liveUrlOf(ctx, page) : null,
    publishedAt: page.publishedAt,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
    madeBy: newest ? makerOf(ctx, page, newest) : null,
  };
}

function deploymentViews(ctx: MockContext, page: PageRow): DeploymentViewDto[] {
  const now = ctx.now();
  return readyVersions(page).map((d) => ({
    id: d.id,
    version: d.version ?? 0,
    checksum: `${d.id.replace(/-/g, "")}${d.id.replace(/-/g, "")}`,
    sizeBytes: d.sizeBytes ?? 0,
    fileCount: d.fileCount ?? 0,
    live: d.live,
    createdAt: d.createdAt,
    publishedAt: d.publishedAt ?? null,
    previewExpiresAt: d.previewExpiresAt && d.previewExpiresAt > now ? d.previewExpiresAt : null,
    madeBy: makerOf(ctx, page, d),
    warnings: d.warnings ?? [],
  }));
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The approval's words, as `describePublish` in `packages/pages` writes them. */
function describePublish(ctx: MockContext, page: PageRow, version: number) {
  const dep = page.deploys.find((d) => d.version === version);
  if (!dep) throw conflict(`"${page.name}" has no version ${version}.`);
  const url = liveUrlOf(ctx, page);
  const live = page.status === "live" ? (page.liveVersion ?? null) : null;
  const files = dep.fileCount ?? 0;
  const size = `${formatSize(dep.sizeBytes ?? 0)}, ${files} file${files === 1 ? "" : "s"}`;
  const rollback = live !== null && version < live;
  const action = rollback ? "Restore page version" : live !== null ? "Update page" : "Publish page";
  const summary = rollback
    ? `Restore version ${version} of ${page.name} at ${url}. Version ${live} stays saved.`
    : live !== null
      ? `Version ${version} of ${page.name} replaces version ${live} at ${url}.`
      : `Version ${version} of ${page.name} goes live at ${url}, visible only to you.`;
  return {
    action,
    summary,
    details: [
      { label: "Page", value: page.title === page.name ? page.name : `${page.title} (${page.name})` },
      { label: "Address", value: url },
      { label: "Version", value: live !== null ? `${version} (replaces ${live})` : `${version}` },
      { label: "Size", value: size },
      { label: "Who can see it", value: "Only you, signed in to polvo, on your network." },
    ],
  };
}

function addRequest(
  ctx: MockContext,
  page: PageRow,
  version: number,
  fields: Pick<ApprovalRow, "status" | "requestedAt" | "expiresAt" | "decidedAt">,
): string {
  const id = ctx.uuid();
  ctx.db.table<ApprovalRow>(APPROVALS).insert({
    id,
    spaceId: page.spaceId,
    kind: "page_publish",
    ...describePublish(ctx, page, version),
    runId: null,
    sessionId: null,
    threadId: null,
    ...fields,
  });
  ctx.db
    .table<RequestRow>(REQUESTS)
    .insert({ id, spaceId: page.spaceId, pageName: page.name, version, applied: false });
  return id;
}

/** Publishes the demo has "already asked about", made the first time pages are read. */
function ensureSeeds(ctx: MockContext): void {
  const marker = ctx.db.table<{ id: string }>(SEEDED);
  if (marker.get("v1")) return;
  marker.insert({ id: "v1" });
  const now = Date.parse(ctx.now());
  for (const seed of PUBLISH_SEEDS) {
    const page = ctx.db.table<PageRow>(T.pages).find((p) => p.name === seed.name);
    if (!page) continue;
    const asked = new Date(now - seed.askedHoursAgo * 3_600_000).toISOString();
    addRequest(ctx, page, seed.version, {
      status: seed.status,
      requestedAt: asked,
      expiresAt: new Date(now + SEEDED_TTL_MS).toISOString(),
      decidedAt: seed.status === "denied" ? new Date(now - 3_600_000).toISOString() : null,
    });
  }
}

function applyPublish(ctx: MockContext, page: PageRow, version: number): PageRow {
  const now = ctx.now();
  return (
    ctx.db.table<PageRow>(T.pages).update(page.id, {
      status: "live",
      liveVersion: version,
      liveUrl: liveUrlOf(ctx, page),
      publishedAt: now,
      updatedAt: now,
      deploys: page.deploys.map((d) => ({
        ...d,
        live: d.version === version,
        publishedAt: d.version === version ? now : (d.publishedAt ?? null),
      })),
    }) ?? page
  );
}

/** What the real host does when an approval resolves: publish what the owner approved. */
function settleApproved(ctx: MockContext): void {
  const requests = ctx.db.table<RequestRow>(REQUESTS);
  for (const r of requests.where((q) => !q.applied)) {
    const approval = ctx.db.table<ApprovalRow>(APPROVALS).get(r.id);
    if (approval?.status !== "approved") continue;
    const page = ctx.db.table<PageRow>(T.pages).find((p) => p.spaceId === r.spaceId && p.name === r.pageName);
    requests.update(r.id, { applied: true });
    if (page && page.deploys.some((d) => d.version === r.version)) applyPublish(ctx, page, r.version);
  }
}

function prepare(ctx: MockContext): void {
  ensureSeeds(ctx);
  settleApproved(ctx);
}

/** A page the browser can show inside a sandboxed frame. */
function previewAddress(html: string): string {
  if (typeof URL.createObjectURL === "function") {
    return URL.createObjectURL(new Blob([html], { type: "text/html" }));
  }
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export const routes = [
  route("GET", "/pages", (ctx) => {
    prepare(ctx);
    return {
      pages: inSpace<PageRow>(ctx, T.pages)
        .sort(byNewest)
        .map((p) => pageView(ctx, p)),
    };
  }),

  route("GET", "/pages/:name", (ctx): PageGetResponse => {
    prepare(ctx);
    const page = byName(ctx);
    return {
      page: pageView(ctx, page),
      deployments: deploymentViews(ctx, page),
      rejected: page.rejected ?? null,
    };
  }),

  route(
    "POST",
    "/pages/:name/deployments/:version/preview",
    (ctx): PagePreviewResponse => {
      const page = byName(ctx);
      const version = Number(ctx.params.version);
      const dep = page.deploys.find((d) => d.version === version && d.status === "ready");
      if (!dep) throw notFound("Version");
      const expires = new Date(Date.parse(ctx.now()) + PREVIEW_TTL_MS).toISOString();
      ctx.db.table<PageRow>(T.pages).update(page.id, {
        deploys: page.deploys.map((d) => (d.id === dep.id ? { ...d, previewExpiresAt: expires } : d)),
      });
      return { previewUrl: previewAddress(previewDocument(page, version)), previewExpiresAt: expires };
    },
  ),

  route("POST", "/pages/:name/publish", (ctx): PagePublishResponse => {
    // Not `prepare`: finishing an approved publish here must come before the lazy settling of
    // approvals, or it would find its own approval already used.
    ensureSeeds(ctx);
    const page = byName(ctx);
    const input = parse(pagePublishInput, ctx.body);
    const requests = ctx.db.table<RequestRow>(REQUESTS);

    if (!input.approvalId) {
      const newest = readyVersions(page)[0];
      const version = input.version ?? newest?.version;
      if (version === undefined || version === null)
        throw conflict(`"${page.name}" has no deployed version yet.`);
      if (!page.deploys.some((d) => d.version === version && d.status === "ready"))
        throw conflict(`"${page.name}" has no version ${version}.`);
      if (page.status === "live" && page.liveVersion === version)
        throw conflict(`Version ${version} of "${page.name}" is already live.`);
      // Asking twice about the same version reuses the open question instead of piling up.
      const open = requests.find((r) => {
        const a = ctx.db.table<ApprovalRow>(APPROVALS).get(r.id);
        return r.spaceId === page.spaceId && r.pageName === page.name && r.version === version &&
          !r.applied && a?.status === "pending" && a.expiresAt > ctx.now();
      });
      if (open) return { status: "needs_approval", approvalId: open.id };
      const now = ctx.now();
      const approvalId = addRequest(ctx, page, version, {
        status: "pending",
        requestedAt: now,
        expiresAt: new Date(Date.parse(now) + APPROVAL_TTL_MS).toISOString(),
        decidedAt: null,
      });
      return { status: "needs_approval", approvalId };
    }

    const req = requests.get(input.approvalId);
    if (!req || req.spaceId !== page.spaceId) throw notFound("Approval");
    if (req.pageName !== page.name) throw conflict("That approval is for another page.");
    const approval = ctx.db.table<ApprovalRow>(APPROVALS).get(req.id);
    if (approval?.status === "pending") throw conflict("That is still waiting for your OK.");
    if (approval?.status !== "approved" || req.applied)
      throw conflict("That approval can't be used: it was declined, ran out, or was already used.");
    requests.update(req.id, { applied: true });
    const next = applyPublish(ctx, page, req.version);
    return {
      status: "ok",
      name: next.name,
      version: req.version,
      liveUrl: liveUrlOf(ctx, next),
    };
  }),

  route("POST", "/pages/:name/unpublish", (ctx) => {
    prepare(ctx);
    const page = byName(ctx);
    const next =
      ctx.db.table<PageRow>(T.pages).update(page.id, {
        status: "unpublished",
        liveVersion: null,
        liveUrl: null,
        updatedAt: ctx.now(),
        deploys: page.deploys.map((d) => ({ ...d, live: false })),
      }) ?? page;
    return { page: pageView(ctx, next) };
  }),

  route("DELETE", "/pages/:name", (ctx) => {
    const page = byName(ctx);
    ctx.db.table<PageRow>(T.pages).remove(page.id);
    ctx.db
      .table<RequestRow>(REQUESTS)
      .removeWhere((r) => r.spaceId === page.spaceId && r.pageName === page.name);
    return undefined;
  }),
];
