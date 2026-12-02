import { z } from "zod";

import { actorKind, isoDate } from "./common.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`). Adapted from ref-a `sites.ts`, renamed to pages.
 *
 * Two sets of shapes live here.
 * - The WIRE shapes (second half of this file) mirror `packages/pages` exactly: what
 *   `GET /pages`, `GET /pages/:name`, the preview, publish and unpublish routes send. The web app
 *   and the mock speak only these.
 * - The STORED shapes (first half: `pageSchema`, `pageDeploySchema`, `pageDetailSchema`) are the
 *   rows the mock keeps and that the chat's mock writes when a scripted run builds a page. They
 *   never cross the wire; the mock's page handlers turn them into the wire shapes.
 *
 * A harness builds a page inside a session worktree. The API validates the build, writes an
 * immutable deploy and publishes by switching a pointer atomically; rollback moves the pointer
 * back. The publish target is a small provider interface: `local` (served on the LAN/tailnet by
 * the app itself) first, wildcard domains and external hosts later.
 */

export const PAGE_NAME_RE = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;

export const PAGE_STATUSES = ["draft", "live", "unpublished"] as const;
export const PAGE_DEPLOY_STATUSES = ["building", "ready", "failed"] as const;
export const PUBLISH_TARGET_KINDS = ["local", "domain", "external"] as const;

export const publishTargetSchema = z.object({
  kind: z.enum(PUBLISH_TARGET_KINDS),
  /** Where the page is (or will be) served. */
  url: z.string(),
  /** Reachable only on the LAN or tailnet. */
  private: z.boolean(),
});
export type PublishTarget = z.infer<typeof publishTargetSchema>;

export const pageDeploySchema = z.object({
  id: z.uuid(),
  /** Assigned when the deploy becomes `ready`. */
  version: z.number().int().positive().nullable(),
  status: z.enum(PAGE_DEPLOY_STATUSES),
  errorCode: z.string().nullable(),
  fileCount: z.number().int().nonnegative().nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  /** The deploy the live pointer serves. */
  live: z.boolean(),
  previewUrl: z.string().nullable(),
  changeSummary: z.string().nullable(),
  /** Session that built it. */
  sessionId: z.uuid().nullable(),
  createdByKind: actorKind,
  createdById: z.string(),
  createdAt: isoDate,
  finishedAt: isoDate.nullable(),
  /** Mock-only extras the page screens read; the chat's mock leaves them out. */
  threadId: z.uuid().nullable().optional(),
  warnings: z.array(z.string()).optional(),
  publishedAt: isoDate.nullable().optional(),
  /** When the current preview link stops working; absent or past = none. */
  previewExpiresAt: isoDate.nullable().optional(),
});
export type PageDeployDto = z.infer<typeof pageDeploySchema>;

export const pageSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  title: z.string(),
  status: z.enum(PAGE_STATUSES),
  target: publishTargetSchema,
  liveUrl: z.string().nullable(),
  liveVersion: z.number().int().positive().nullable(),
  publishedAt: isoDate.nullable(),
  /** Workspace whose worktree holds the source. */
  workspaceId: z.uuid().nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type PageDto = z.infer<typeof pageSchema>;

/** Stored: a page and all its versions, as the mock keeps them. Not on the wire. */
export const pageDetailSchema = pageSchema.extend({
  deploys: z.array(pageDeploySchema),
  /** Mock-only: the last upload an agent made that was refused (see `deployRejectionSchema`). */
  rejected: z.lazy(() => deployRejectionSchema).nullable().optional(),
});
export type PageDetailDto = z.infer<typeof pageDetailSchema>;

/* ================================================================================================
 * WIRE SHAPES: mirror `packages/pages` (`service.ts` PageView / DeploymentView / DeployResult,
 * `routes.ts`). Fields marked "NOT IN packages/pages YET" are optional additions the screens use
 * when present and do without when absent; each is listed in the ui-pages report.
 * ============================================================================================== */

/** Who made a version, so the owner can open that chat. Sent by the server (from the run that deployed it). */
export const pageMakerSchema = z.object({
  agentId: z.uuid(),
  /** The agent's thread (`/chat/:threadId`). */
  threadId: z.uuid().nullable(),
});
export type PageMakerDto = z.infer<typeof pageMakerSchema>;

/** `PageView`: one row of `GET /pages`, and `page` in `GET /pages/:name`. */
export const pageViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  title: z.string(),
  status: z.enum(PAGE_STATUSES),
  target: z.enum(PUBLISH_TARGET_KINDS),
  liveVersion: z.number().int().positive().nullable(),
  latestVersion: z.number().int().positive().nullable(),
  /** Set when the page is live. Built by the server, never by a client. */
  liveUrl: z.string().nullable(),
  publishedAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  /** Who made the newest version. */
  madeBy: pageMakerSchema.nullable().optional(),
});
export type PageViewDto = z.infer<typeof pageViewSchema>;

/** `DeploymentView`: one version of a page. */
export const deploymentViewSchema = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  checksum: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
  live: z.boolean(),
  createdAt: isoDate,
  publishedAt: isoDate.nullable(),
  /** When the current preview link stops working; null when there is none (never made, or expired). */
  previewExpiresAt: isoDate.nullable(),
  /** Who made this version; absent when its run is gone. */
  madeBy: pageMakerSchema.nullable().optional(),
  /** Mock only: the server sends `warnings` once, at upload, and does not keep them. */
  warnings: z.array(z.string()).optional(),
});
export type DeploymentViewDto = z.infer<typeof deploymentViewSchema>;

/** One reason a build was refused (`DeployIssue`). `message` is plain language. */
export const deployIssueSchema = z.object({
  reason: z.string(),
  message: z.string(),
  /** The server names the file as `path`; the mock as `file`. */
  path: z.string().optional(),
  file: z.string().optional(),
  line: z.number().int().optional(),
});
export type DeployIssueDto = z.infer<typeof deployIssueSchema>;

/** Mock only: a refused upload writes nothing on the server, so it never sends this. */
export const deployRejectionSchema = z.object({
  at: isoDate,
  madeBy: pageMakerSchema.nullable().optional(),
  issues: z.array(deployIssueSchema),
});
export type DeployRejectionDto = z.infer<typeof deployRejectionSchema>;

/** `GET /pages` -> `{ pages }`. */
export const pageListResponseSchema = z.object({ pages: z.array(pageViewSchema) });
export type PageListResponse = z.infer<typeof pageListResponseSchema>;

/** `GET /pages/:name`. `deployments` are newest first. */
export const pageGetResponseSchema = z.object({
  page: pageViewSchema,
  deployments: z.array(deploymentViewSchema),
  rejected: deployRejectionSchema.nullable().optional(),
});
export type PageGetResponse = z.infer<typeof pageGetResponseSchema>;

/** `POST /pages/:name/deployments/:version/preview`. */
export const pagePreviewResponseSchema = z.object({ previewUrl: z.string(), previewExpiresAt: isoDate });
export type PagePreviewResponse = z.infer<typeof pagePreviewResponseSchema>;

/** `POST /pages/:name/publish`. Without `approvalId` it asks; with it, after approval, it acts. */
export const pagePublishInput = z.strictObject({
  version: z.number().int().positive().optional(),
  approvalId: z.string().min(1).max(100).optional(),
});
export type PagePublishInput = z.infer<typeof pagePublishInput>;

/** `202` while the owner has not answered; `200` once it is live. */
export const pagePublishResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("needs_approval"), approvalId: z.string() }),
  z.object({ status: z.literal("ok"), name: z.string(), version: z.number().int().positive(), liveUrl: z.string() }),
]);
export type PagePublishResponse = z.infer<typeof pagePublishResponseSchema>;

/** `POST /pages/:name/unpublish`. */
export const pageUnpublishResponseSchema = z.object({ page: pageViewSchema });
export type PageUnpublishResponse = z.infer<typeof pageUnpublishResponseSchema>;

/** `422` from `POST /pages/:name/deployments`: nothing was stored. */
export const pageUploadRejectedBodySchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
  issues: z.array(deployIssueSchema),
});
export type PageUploadRejectedBody = z.infer<typeof pageUploadRejectedBodySchema>;
