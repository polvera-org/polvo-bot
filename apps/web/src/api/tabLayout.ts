import type { TabLayoutDto, TabLayoutPut } from "@polvo/shared";

import { request } from "./client";

/**
 * The open tabs and panes, per user and space (`/api/me/tab-layout`; the blueprint's section 2.8).
 * One document, replaced whole: the last write wins, and `rev` counts the saves (0: never saved).
 * The mock answers the same.
 */

export const getTabLayout = () => request<TabLayoutDto>("/me/tab-layout");
export const putTabLayout = (body: TabLayoutPut) =>
  request<TabLayoutDto>("/me/tab-layout", { method: "PUT", body });
