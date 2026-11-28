// What a call's talker is told besides the agent's instructions, gathered once when the call starts
// (`POST /api/calls`) and handed to the plugin's `registerCall`: the head of the agent's MEMORY.md
// (read as its runs read it) and the agents it may delegate to (the list the `delegate` host tool
// allows). Only this agent's memory, in this space. Nothing of the chat the call was placed from:
// the call starts on what the owner says, not on the chat's open threads. Kept in the live call's
// memory, never stored. The plugin caps, masks and fences each.
//
// Each part is best effort: a part that cannot be read is logged and left out, and the call starts
// without it.
import { listDelegates } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import type { ApiDeps } from "../../deps.js";
import { MAX_PROMPT_MEMORY_CHARS, type CallContext } from "../../plugins/registry.js";

/** Bytes of MEMORY.md read for a call: enough for the prompt's cap in any script (4 bytes a character at most). */
export const CALL_MEMORY_BYTES = MAX_PROMPT_MEMORY_CHARS * 4;

/** The talker's context for a call to `agentId`. */
export async function callContextOf(
  deps: Pick<ApiDeps, "engine" | "log">,
  space: SpaceRef,
  agentId: string,
): Promise<CallContext> {
  const left = (err: unknown, part: "memory" | "team") => {
    deps.log.warn(
      { err, spaceId: space.id, agentId, part },
      "calls: could not read a part of the talker's context; the call starts without it",
    );
    return null;
  };
  // The file read goes on beside the database read.
  const reading = deps.engine.memory.index(space, agentId, { maxBytes: CALL_MEMORY_BYTES }).then(
    (m) => (m ? { text: m.text, cut: m.truncated } : null),
    (err: unknown) => left(err, "memory"),
  );
  // All of them: the prompt lists MAX_PROMPT_TEAM and counts the rest.
  const team = await listDelegates(space, agentId).then(
    (agents) => agents.filter((a) => a.id !== agentId).map((a) => ({ name: a.name, description: a.description })),
    (err: unknown) => left(err, "team"),
  );
  const memory = await reading;
  return {
    ...(memory ? { memory } : {}),
    ...(team?.length ? { team } : {}),
  };
}
