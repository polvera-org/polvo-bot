// A stacked child its lead merged has no copy or branch left: its work is in the lead's branch and
// goes out with the lead's pull request. The owner's push and pull request asks the child's own
// session, so it is refused here, in the actions, before anything else reads the folder.
import type { SpaceRef } from "@polvo/kernel";
import { getAgent, getChildByThread, getThread } from "@polvo/db";
import type { Session } from "@polvo/db";

import { EngineError } from "../../core/errors.js";

/**
 * `detail.reason` of the owner's "Open a pull request" on a stacked child its lead merged: its copy
 * and branch are gone, and its work goes out with the lead's pull request.
 */
export const MERGED_INTO_LEAD_REFUSAL = "merged_into_lead";

/** Refuses with that reason when the session's chat is a child its lead merged. */
export async function refuseOnMergedChild(space: SpaceRef, session: Session): Promise<void> {
  if (!session.threadId) return;
  const threadId = session.threadId;
  const merged = await (async () => {
    const child = await getChildByThread(space, threadId);
    if (child?.state !== "merged") return null;
    const lead = await getThread(space, child.parentThreadId);
    const leadAgent = lead?.agentId ? await getAgent(space, lead.agentId) : null;
    const title = lead
      ? lead.title.trim() || (lead.isDefault ? (leadAgent?.name ?? "the lead") : "New chat")
      : "the lead's chat";
    return { leadThreadId: child.parentThreadId, title };
  })();
  if (!merged) return;
  throw new EngineError(
    "refused",
    `Merged into ${merged.title}. It goes out with that chat's pull request.`,
    { reason: MERGED_INTO_LEAD_REFUSAL, leadThreadId: merged.leadThreadId },
  );
}
