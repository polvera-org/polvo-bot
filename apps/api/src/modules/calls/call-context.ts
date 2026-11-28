// What a call's talker is told besides the agent's instructions and the chat's summary, gathered
// once when the call starts (`POST /api/calls`) and handed to the plugin's `registerCall`: the head
// of the agent's MEMORY.md (read as its runs read it), the agents it may delegate to (the list the
// `delegate` host tool allows), and the last messages of the chat the call was started from (the
// owner's and the agent's text only). Only this agent's memory and this chat's messages, in this
// space. Kept in the live call's memory, never stored. The plugin caps, masks and fences each.
//
// Each part is best effort: a part that cannot be read is logged and left out, and the call starts
// without it.
import { listDelegates, pageThread, type ThreadItem } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import type { ApiDeps } from "../../deps.js";
import { MAX_PROMPT_CHAT_MESSAGES, MAX_PROMPT_MEMORY_CHARS, type CallContext } from "../../plugins/registry.js";

/** Bytes of MEMORY.md read for a call: enough for the prompt's cap in any script (4 bytes a character at most). */
export const CALL_MEMORY_BYTES = MAX_PROMPT_MEMORY_CHARS * 4;
/** Transcript items (messages and runs) looked through for the chat's last messages. */
export const CALL_CHAT_ITEMS = 40;

type ChatMessage = NonNullable<CallContext["recentChat"]>[number];

const isCallCard = (card: unknown) => !!card && typeof card === "object" && (card as { kind?: unknown }).kind === "call";

/**
 * A transcript item as a chat message the talker may read, or null: the owner's sent messages, the
 * agent's own messages, and the answer of a finished run of this agent. Never a tool's output, a call's transcript, a
 * teammate's or a routine's message, or the app's own notices.
 */
function chatMessageOf(item: ThreadItem, agentId: string): ChatMessage | null {
  if (item.kind === "run") {
    const report = item.run.report as { summary?: unknown } | null;
    const answered = item.run.status === "succeeded" && item.run.agentId === agentId;
    const text = answered && typeof report?.summary === "string" ? report.summary.trim() : "";
    return text ? { from: "agent", text } : null;
  }
  const m = item.message;
  if (m.status !== "sent" || isCallCard(m.card) || !m.text.trim()) return null;
  if (m.authorKind === "owner" || m.authorKind === "channel") return { from: "owner", text: m.text.trim() };
  if (m.authorKind === "agent" && m.authorRef === agentId) return { from: "agent", text: m.text.trim() };
  return null;
}

/** The talker's context for a call to `agentId`, from `threadId` when the call was started in a chat. */
export async function callContextOf(
  deps: Pick<ApiDeps, "engine" | "log">,
  space: SpaceRef,
  agentId: string,
  threadId: string | null,
): Promise<CallContext> {
  const left = (err: unknown, part: "memory" | "team" | "recent chat") => {
    deps.log.warn(
      { err, spaceId: space.id, agentId, threadId, part },
      "calls: could not read a part of the talker's context; the call starts without it",
    );
    return null;
  };
  // The file read goes on beside the two database reads, which go one after the other.
  const reading = deps.engine.memory.index(space, agentId, { maxBytes: CALL_MEMORY_BYTES }).then(
    (m) => (m ? { text: m.text, cut: m.truncated } : null),
    (err: unknown) => left(err, "memory"),
  );
  // All of them: the prompt lists MAX_PROMPT_TEAM and counts the rest.
  const team = await listDelegates(space, agentId).then(
    (agents) => agents.filter((a) => a.id !== agentId).map((a) => ({ name: a.name, description: a.description })),
    (err: unknown) => left(err, "team"),
  );
  const recentChat = threadId
    ? await pageThread(space, threadId, { limit: CALL_CHAT_ITEMS }).then(
        (page) =>
          page.items
            .map((i) => chatMessageOf(i, agentId))
            .filter((m): m is ChatMessage => m !== null)
            .slice(-MAX_PROMPT_CHAT_MESSAGES),
        (err: unknown) => left(err, "recent chat"),
      )
    : null;
  const memory = await reading;
  return {
    ...(memory ? { memory } : {}),
    ...(team?.length ? { team } : {}),
    ...(recentChat?.length ? { recentChat } : {}),
  };
}
