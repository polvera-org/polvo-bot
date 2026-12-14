import { EmptyState } from "@polvo/ui";
import { useLocation } from "react-router";

import { parseFileUrl } from "./urls";

/** Placeholder: route `/folders/:workspaceId/*`, one file. The viewer lands in its own step. */
export function FileScreen() {
  const { pathname } = useLocation();
  const file = parseFileUrl(pathname);
  return <EmptyState title={file?.path ?? "File"} description="This file will show here." />;
}
