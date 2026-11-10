import { z } from "zod";

import { actorKind, isoDate } from "./common.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`). Adapted from dex `sites.ts`, renamed to pages.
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

/** `GET /pages/:name`. */
export const pageDetailSchema = pageSchema.extend({ deploys: z.array(pageDeploySchema) });
export type PageDetailDto = z.infer<typeof pageDetailSchema>;

export const pageDeleteInput = z.strictObject({ confirmName: z.string() });
export type PageDeleteInput = z.infer<typeof pageDeleteInput>;
