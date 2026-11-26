// The line a run gets when the app stopped while it was active. Written by the runner on a
// graceful stop (`EngineRuns.shutdown`) and by recovery at the next start for a run the stop did
// not end (architecture 5.5). One sentence for both: the owner cannot tell them apart, and the
// next message resumes the conversation either way.
import type { RunEventOf } from "@polvo/kernel";

/** `branch`: the run's session branch, when it works in a checkout. */
export function restartNotice(branch: string | null): RunEventOf<"notice"> {
  return {
    type: "notice",
    code: "restart",
    message: branch
      ? `The app restarted while this run was active. Your work is kept on branch ${branch}.`
      : "The app restarted while this run was active. Files in the working folder are kept.",
  };
}

/** True when a stored log already has the notice (the graceful stop wrote it, then ran out of time). */
export const hasRestartNotice = (events: readonly { type: string; data: unknown }[]): boolean =>
  events.some(
    (e) => e.type === "notice" && (e.data as { code?: unknown } | null)?.code === "restart",
  );
