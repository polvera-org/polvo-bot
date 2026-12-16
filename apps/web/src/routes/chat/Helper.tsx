import { useEffect, useState } from "react";

import type { HelperState } from "../../components/HelperRow";
import { markdownToPlain } from "../../lib/plainText";
import { applyRunEvent, lastActionOf, newRunView, type RunView } from "./run";
import { followRun } from "./runFeeds";

/**
 * A helper's run while it works, from its feed, for the line its row shows: one feed per run,
 * shared with every other row and opened run that follows it (`followRun`). Nothing is followed for
 * a helper that is done (`runId` null). The call screen reads a hand-off's run with it too.
 */
export function useHelperRun(runId: string | null): RunView | null {
  const [view, setView] = useState<RunView | null>(null);
  useEffect(() => {
    if (!runId) return;
    let now = newRunView(runId);
    return followRun(runId, {
      onEvent: (e) => {
        now = applyRunEvent(now, e);
        setView(now);
      },
      onEnd: () => undefined,
    });
  }, [runId]);
  return view?.runId === runId ? view : null;
}

/** The first line of a helper's summary that has words, as plain words. */
const firstLine = (md: string) => markdownToPlain(md.split("\n").find((l) => l.trim()) ?? "").trim();

/**
 * The line a helper's row shows. Working: its last action so far, in the words the chat uses for a
 * run's steps, else "Working on it…". Done: the first line of its summary, else "Done.". Failed:
 * "Couldn't finish." Stopped: its run ended with no word from it.
 */
export function helperLine(
  state: HelperState,
  summary: string | null,
  run: RunView | null,
): string {
  switch (state) {
    case "working":
      return (run ? lastActionOf(run) : null) ?? "Working on it…";
    case "done":
      return firstLine(summary ?? "") || "Done.";
    case "failed":
      return "Couldn't finish.";
    case "stopped":
      return "Stopped before it finished.";
  }
}
