/**
 * Publish targets (architecture 13.2, PAGE-8). An interface inside this package, not a kernel
 * extension point: it becomes one when a second target is built by something else.
 *
 * v1 ships `local`: the app serves the page itself on the pages listener (127.0.0.1:4430, on
 * the tailnet as :8443), behind the owner's sign-in. `domain` (ref-a's wildcard-domain publisher)
 * and `external` are declared so pages and the UI can name them; both refuse every call.
 */
import { PagesError } from "./errors.js";
import type { DeployStore } from "./store.js";

export type TargetKind = "local" | "domain" | "external";

export interface PageRef {
  spaceId: string;
  spaceSlug: string;
  pageId: string;
  name: string;
}

export interface DeploymentRef {
  deploymentId: string;
  version: number;
  checksum: string;
}

export interface PublishTarget {
  kind: TargetKind;
  /** False for a declared target that is not built yet. */
  available: boolean;
  liveUrl(page: PageRef): string;
  previewUrl(page: PageRef, token: string): string;
  /** Makes this deployment the live one. Atomic. */
  activate(page: PageRef, deployment: DeploymentRef): Promise<void>;
  /** Takes the page offline; deployments are kept. */
  deactivate(page: PageRef): Promise<void>;
  /** Removes everything the target holds for the page. */
  remove(page: PageRef): Promise<void>;
}

/** Strips a trailing slash so URLs join cleanly. */
const trimBase = (url: string) => url.replace(/\/+$/, "");

/**
 * The local target. `baseUrl` is the pages origin as the owner's browser reaches it, e.g.
 * `http://127.0.0.1:4430` in development or `https://box.tailnet.ts.net:8443` on the homelab.
 */
export function createLocalTarget(store: DeployStore, opts: { baseUrl: string }): PublishTarget {
  const base = trimBase(opts.baseUrl);
  return {
    kind: "local",
    available: true,
    liveUrl: (page) => `${base}/${encodeURIComponent(page.spaceSlug)}/${encodeURIComponent(page.name)}/`,
    previewUrl: (_page, token) => `${base}/_p/${token}/`,
    activate: (page, deployment) => store.setCurrent({ spaceId: page.spaceId, pageId: page.pageId }, deployment.deploymentId),
    deactivate: (page) => store.setCurrent({ spaceId: page.spaceId, pageId: page.pageId }, null),
    remove: (page) => store.removePage({ spaceId: page.spaceId, pageId: page.pageId }),
  };
}

/** A target that is declared but not built in v1. Every call refuses with a plain message. */
export function createUnavailableTarget(kind: Exclude<TargetKind, "local">): PublishTarget {
  const error = () => new PagesError("unavailable", `Publishing to a ${kind} target is not available in this version.`);
  const refuse = (): never => {
    throw error();
  };
  return {
    kind,
    available: false,
    liveUrl: refuse,
    previewUrl: refuse,
    activate: () => Promise.reject(error()),
    deactivate: () => Promise.resolve(),
    remove: () => Promise.resolve(),
  };
}
