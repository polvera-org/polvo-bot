import type {
  ApprovalDto,
  DeploymentViewDto,
  PageGetResponse,
  PageListResponse,
  PagePreviewResponse,
  PagePublishResponse,
  PageUnpublishResponse,
  PageViewDto,
} from "@polvo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import { useActiveSpaceId } from "../state/activeSpace";
import { decideApproval, listApprovals } from "./chat";
import { ApiError, request } from "./client";
import { useInvalidateSpace, useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * Pages: static sites an agent builds and the owner publishes. Every path and body here is the
 * shape `packages/pages` answers (see its README, "API routes"); only the transport differs.
 *
 * Every address comes from the server: `liveUrl` from the list and from one page, a preview
 * address only from the preview call. Nothing here builds a URL.
 */
export type Page = PageViewDto;
export type PageVersion = DeploymentViewDto;
export type PageGet = PageGetResponse;

const path = (name: string) => `/pages/${encodeURIComponent(name)}`;

export const listPages = async () => (await request<PageListResponse>("/pages")).pages;
export const getPage = (name: string) => request<PageGet>(path(name));

/** A fresh preview link for one version. The server's previous link for it stops working. */
export const issuePreview = (name: string, version: number) =>
  request<PagePreviewResponse>(`${path(name)}/deployments/${version}/preview`, { method: "POST" });

/** Ask to publish (or restore) a version. The answer is an approval to settle first. */
export const requestPublish = (name: string, version?: number) =>
  request<PagePublishResponse>(`${path(name)}/publish`, {
    method: "POST",
    body: version === undefined ? {} : { version },
  });

/** After the approval is approved: make it live. */
export const completePublish = (name: string, approvalId: string, version?: number) =>
  request<PagePublishResponse>(`${path(name)}/publish`, {
    method: "POST",
    body: version === undefined ? { approvalId } : { approvalId, version },
  });

export const unpublishPage = async (name: string) =>
  (await request<PageUnpublishResponse>(`${path(name)}/unpublish`, { method: "POST" })).page;
export const deletePage = (name: string) => request<void>(path(name), { method: "DELETE" });

/** The id of the approval a publish request raised. Anything else means the server skipped asking. */
export async function askToPublish(name: string, version?: number): Promise<string> {
  const r = await requestPublish(name, version);
  if (r.status !== "needs_approval") throw new Error("Publishing did not ask for an OK.");
  return r.approvalId;
}

/** Settle an approval, and when it is approved, finish the publish it was for. */
export async function answerPublish(
  name: string,
  approvalId: string,
  decision: "approve" | "deny",
  version?: number,
): Promise<void> {
  try {
    await decideApproval(approvalId, decision);
  } catch (err) {
    // Already answered (here a moment ago, or in a chat): carry on and finish if it was a yes.
    if (!(err instanceof ApiError && err.status === 409) || decision === "deny") throw err;
  }
  if (decision !== "approve") return;
  try {
    await completePublish(name, approvalId, version);
  } catch (err) {
    // The host finishes an approved publish by itself; if it got there first, this is refused
    // harmlessly and the page is (or in a moment will be) live with the version asked for.
    if (err instanceof ApiError && (err.status === 409 || err.status === 403)) {
      for (let tries = 0; tries < PUBLISH_SETTLE_TRIES; tries++) {
        const now = await getPage(name);
        if (now.page.status === "live" && (version === undefined || now.page.liveVersion === version))
          return;
        await new Promise((r) => setTimeout(r, PUBLISH_SETTLE_MS));
      }
    }
    throw err;
  }
}

/** How long to wait for the host to finish an approved publish that the route was refused. */
const PUBLISH_SETTLE_TRIES = 8;
const PUBLISH_SETTLE_MS = 400;

/**
 * Ask, approve and finish in one go: for a screen whose own confirm sheet already said exactly
 * what happens and got the owner's tap (the chat's page card).
 */
export async function publishNow(name: string, version: number): Promise<void> {
  const approvalId = await askToPublish(name, version);
  await answerPublish(name, approvalId, "approve", version);
}

/* ---- hooks ---- */

export const usePages = () => useSpaceQuery(["pages"], listPages);
export const usePageDetail = (name: string) =>
  useSpaceQuery(["pages", name], () => getPage(name), name !== "");

/**
 * What the chat's page card reads: the page as one object, with its address under `target`.
 * `url` is empty until the page is live, because the server only says where a page lives once it does.
 */
export function usePage(name: string) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "pages", name),
    queryFn: () => getPage(name),
    enabled: spaceId !== null && name !== "",
    select: (d: PageGet) => ({
      ...d.page,
      versions: d.deployments,
      target: { kind: d.page.target, url: d.page.liveUrl ?? "", private: true },
    }),
  });
}

/** How long before a preview link ends to ask for a new one. */
export const PREVIEW_RENEW_BEFORE_MS = 60_000;
/** Never sooner than this, so a very short link cannot make a loop. */
export const PREVIEW_RENEW_MIN_MS = 5_000;

/** Milliseconds until the link should be renewed. Pure, so it is easy to test. */
export function previewRenewDelay(expiresAt: string, now = Date.now()): number {
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return PREVIEW_RENEW_MIN_MS;
  return Math.min(
    Math.max(at - now - PREVIEW_RENEW_BEFORE_MS, PREVIEW_RENEW_MIN_MS),
    2 ** 31 - 1,
  );
}

/**
 * The preview link of one version. It asks once, keeps the link while it works, and swaps it for
 * a fresh one a minute before it ends (or when the tab wakes up after it did), so the page in the
 * frame is never left pointing at a dead link. Keyed apart from the page, so publishing does not
 * hand out a new link.
 */
export function usePagePreview(name: string, version: number | null) {
  const spaceId = useActiveSpaceId();
  const query = useQuery({
    queryKey: spaceKey(spaceId, "page-previews", name, version),
    queryFn: () => issuePreview(name, version ?? 0),
    enabled: spaceId !== null && name !== "" && version !== null,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  const { refetch } = query;
  const expiresAt = query.data?.previewExpiresAt ?? null;
  useEffect(() => {
    if (expiresAt === null) return;
    const timer = setTimeout(() => void refetch(), previewRenewDelay(expiresAt));
    const wake = () => {
      if (document.visibilityState === "visible" && Date.parse(expiresAt) - Date.now() < 30_000)
        void refetch();
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [expiresAt, refetch]);
  return query;
}

/** A publish the owner has been asked about, read back from the approvals. */
export interface PublishRequest {
  approval: ApprovalDto;
  /** The page's name (the server's detail line says "Title (name)"). */
  pageName: string | null;
  version: number | null;
}

const detail = (a: ApprovalDto, label: string) => a.details.find((d) => d.label === label)?.value;

/** Reads the page name and version out of what the server told the owner ("Page", "Version"). */
export function readPublishRequest(approval: ApprovalDto): PublishRequest {
  const page = detail(approval, "Page");
  const named = page ? /\(([a-z][a-z0-9-]*)\)$/.exec(page) : null;
  const version = /^\d+/.exec(detail(approval, "Version") ?? "");
  return {
    approval,
    pageName: named?.[1] ?? page ?? null,
    version: version ? Number(version[0]) : null,
  };
}

/**
 * Publishes waiting for the owner's OK, and the ones the owner declined. Both come from the
 * approvals, which is where the server keeps them. Waits for `ready` so a mock that creates
 * them on first read has done so.
 */
export function usePublishRequests(ready = true) {
  const pending = useSpaceQuery(
    ["approvals", "page_publish", "pending"],
    async () => (await listApprovals("pending")).filter((a) => a.kind === "page_publish"),
    ready,
  );
  const denied = useSpaceQuery(
    ["approvals", "page_publish", "denied"],
    async () => (await listApprovals("denied")).filter((a) => a.kind === "page_publish"),
    ready,
  );
  return {
    pending: (pending.data ?? []).map(readPublishRequest),
    denied: (denied.data ?? []).map(readPublishRequest),
    isPending: ready && (pending.isPending || denied.isPending),
  };
}

export function useAskToPublish() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ name, version }: { name: string; version?: number }) =>
      askToPublish(name, version),
    onSuccess: () => invalidate("approvals"),
  });
}

export function useAnswerPublish() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: (v: {
      name: string;
      approvalId: string;
      decision: "approve" | "deny";
      version?: number;
    }) => answerPublish(v.name, v.approvalId, v.decision, v.version),
    // Also on failure: a 409 means it was answered somewhere else, so read it again.
    onSettled: () => Promise.all([invalidate("pages"), invalidate("approvals"), invalidate("threads")]),
  });
}

/** Ask, approve and finish. See `publishNow`. */
export function usePublishPage() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: ({ name, version }: { name: string; version: number }) =>
      publishNow(name, version),
    onSettled: () => Promise.all([invalidate("pages"), invalidate("approvals")]),
  });
}

export function useUnpublishPage() {
  const invalidate = useInvalidateSpace();
  return useMutation({ mutationFn: unpublishPage, onSuccess: () => invalidate("pages") });
}

export function useDeletePage() {
  const invalidate = useInvalidateSpace();
  return useMutation({
    mutationFn: deletePage,
    onSuccess: () => Promise.all([invalidate("pages"), invalidate("page-previews")]),
  });
}
