// What a call's talker is told besides the agent's instructions, gathered once when the call starts
// (`POST /api/calls`) and handed to the plugin's `registerCall`: the head of the agent's MEMORY.md
// (read as its runs read it), the agents it may delegate to (the list the `delegate` host tool
// allows), and, for a call placed from a chat, that chat: its current segment's stored summary
// (written when the chat was compacted or handed over; none is written for the call) and its newest
// CALL_CHAT_ITEMS transcript items as lines, oldest first, without what `/clear` hid. Only this
// agent's memory and chat, in this space. Kept in the live call's memory, never stored, never
// refreshed during the call. No model is asked. The host neither cuts nor masks the chat's text (a
// cut before masking could split a secret); it bounds the read by item count. The plugin masks,
// caps and fences each part.
//
// Each part is best effort: a part that cannot be read is logged and left out, and the call starts
// without it.
import { getCurrentSegment, listDelegates, pageThread, type ThreadItem } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import type { ApiDeps } from "../../deps.js";
import { MAX_PROMPT_MEMORY_CHARS, type CallContext } from "../../plugins/registry.js";

/** Bytes of MEMORY.md read for a call: enough for the prompt's cap in any script (4 bytes a character at most). */
export const CALL_MEMORY_BYTES = MAX_PROMPT_MEMORY_CHARS * 4;

/** Transcript items of the chat read for a call: the prompt lists fewer, newest kept. */
export const CALL_CHAT_ITEMS = 30;

type ChatLine = NonNullable<CallContext["chat"]>["lines"][number];

const blank = (text: string) => text.trim() === "";

/**
 * A chat's transcript items as the talker's lines, in their order. A message is a line when it was
 * sent and has text (a card alone is not). A run is the agent's line when it ended with a summary in
 * its report: a succeeded run's summary is its reply; a cancelled, capped or timed-out run's summary
 * is only its last output (or its error, when it had none), so its line says the run ended without a
 * reply, as the chat's record does (`outcomeText` in the engine's `runs/record.ts`). A failed run and
 * a run still going are left out.
 */
export function chatLinesOf(items: readonly ThreadItem[]): ChatLine[] {
  const lines: ChatLine[] = [];
  for (const item of items) {
    if (item.kind === "message") {
      const m = item.message;
      if (m.status !== "sent" || blank(m.text)) continue;
      const who = m.authorKind === "owner" ? "owner" : m.authorKind === "agent" ? "agent" : "other";
      lines.push({ who, text: m.text });
    } else {
      const { run } = item;
      if (run.status === "failed" || run.status === "queued" || run.status === "running") continue;
      const report = run.report && typeof run.report === "object" ? (run.report as { summary?: unknown }) : null;
      if (typeof report?.summary !== "string" || blank(report.summary)) continue;
      lines.push({ who: "agent", text: run.status === "succeeded" ? report.summary : unfinishedText(run, report.summary) });
    }
  }
  return lines;
}

/** A run that ended without a reply, and its last output: never the agent's reply (`record.ts`). */
function unfinishedText(run: { status: string; endReason: string | null }, summary: string): string {
  const how = [run.status.replace(/_/g, " "), run.endReason].filter(Boolean).join(", ");
  return `(run ${how}, no reply) Its last output: ${summary.trim()}`;
}

/** The talker's context for a call to `agentId`, placed from the chat `threadId` (null: none). */
export async function callContextOf(
  deps: Pick<ApiDeps, "engine" | "log">,
  space: SpaceRef,
  agentId: string,
  threadId: string | null,
): Promise<CallContext> {
  const left = (err: unknown, part: "memory" | "team" | "chat") => {
    deps.log.warn(
      { err, spaceId: space.id, agentId, part },
      "calls: could not read a part of the talker's context; the call starts without it",
    );
    return null;
  };
  // The file read goes on beside the database reads, which run one at a time.
  const reading = deps.engine.memory.index(space, agentId, { maxBytes: CALL_MEMORY_BYTES }).then(
    (m) => (m ? { text: m.text, cut: m.truncated } : null),
    (err: unknown) => left(err, "memory"),
  );
  // All of them: the prompt lists MAX_PROMPT_TEAM and counts the rest.
  const team = await listDelegates(space, agentId).then(
    (agents) => agents.filter((a) => a.id !== agentId).map((a) => ({ name: a.name, description: a.description })),
    (err: unknown) => left(err, "team"),
  );
  const chat = threadId ? await chatOf(space, threadId).catch((err: unknown) => left(err, "chat")) : null;
  const memory = await reading;
  return {
    ...(memory ? { memory } : {}),
    ...(team?.length ? { team } : {}),
    ...(chat ? { chat } : {}),
  };
}

/**
 * The chat's summary and newest lines; null when it has neither. `more`: the chat has older items
 * than the CALL_CHAT_ITEMS read, so the prompt says older messages are not listed.
 */
async function chatOf(space: SpaceRef, threadId: string): Promise<NonNullable<CallContext["chat"]> | null> {
  const stored = (await getCurrentSegment(space, threadId))?.summary ?? null;
  const summary = stored && !blank(stored) ? stored : null;
  const page = await pageThread(space, threadId, { limit: CALL_CHAT_ITEMS });
  const lines = chatLinesOf(page.items);
  if (!summary && !lines.length) return null;
  return { summary, lines, ...(page.nextBefore !== null ? { more: true } : {}) };
}
