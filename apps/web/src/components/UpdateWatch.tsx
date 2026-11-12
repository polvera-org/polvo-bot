import { useToast } from "@polvo/ui";
import { useEffect } from "react";

import { hardReload, startUpdateWatch } from "../lib/update";

/**
 * Mounted once inside the toast provider: watches for a newer build (lib/update.ts) and, when it
 * can't reload by itself without losing something, asks with a toast that stays until answered.
 */
export function UpdateWatch(): null {
  const { toast } = useToast();
  useEffect(
    () =>
      startUpdateWatch(() => {
        toast({
          id: "polvo-update",
          title: "Polvo was updated",
          description: "Reload to use the new version.",
          duration: 0,
          action: { label: "Reload", onClick: () => void hardReload() },
        });
      }),
    [toast],
  );
  return null;
}
