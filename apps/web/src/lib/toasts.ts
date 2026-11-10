import { useToast } from "@polvo/ui";
import { useCallback } from "react";

/**
 * Danger toast for a failed mutation, with a "Try again" action that re-runs it. Every write that
 * can fail uses this, so a failed edit is never silent and never a dead end.
 */
export function useFailureToast(): (title: string, retry: () => void) => void {
  const { toast } = useToast();
  return useCallback(
    (title, retry) =>
      toast({ title, variant: "danger", action: { label: "Try again", onClick: retry } }),
    [toast],
  );
}
