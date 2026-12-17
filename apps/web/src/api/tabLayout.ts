import type { TabLayoutDto, TabLayoutPut } from "@polvo/shared";

import { request } from "./client";

/**
 * The open tabs and panes, per user and space (`/api/me/tab-layout`; the blueprint's section 2.8).
 * One document, replaced whole: the last write wins, and `rev` counts the saves (0: never saved).
 * The mock answers the same.
 */

export const getTabLayout = () => request<TabLayoutDto>("/me/tab-layout");
/** `keepalive`: sent as the page goes (`pagehide`), the request outlives it. */
export const putTabLayout = (body: TabLayoutPut, opts: { keepalive?: boolean } = {}) =>
  request<TabLayoutDto>("/me/tab-layout", {
    method: "PUT",
    body,
    ...(opts.keepalive ? { keepalive: true } : {}),
  });
