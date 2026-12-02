// Turns of silence (issue #64, round 2: found on the owner's first real call). After `turn_timeout`
// seconds with nobody speaking (`agents.ts`: 30, ElevenLabs' most), ElevenLabs asks for a turn
// anyway, with `...` as the owner's words. That is not the owner speaking, so the talker decides
// such a turn in code, without the fast model:
//   - news waiting (a finished hand-off not reported yet, an approval not mentioned yet): the turn
//     goes on as the page's `[[polvo-done]]` nudge, and the agent reports it;
//   - otherwise silence: a function call to ElevenLabs' `skip_turn` system tool when the request
//     offers it, else an empty completed response (no message at all).
// Should ElevenLabs call again with `skip_turn`'s output, that is silence too, answered with the
// empty response, never a second `skip_turn`.
import { isRecord } from "@polvo/base";

import { isSilenceText, textOf } from "./convert.js";
import type { ResponsesWriter } from "./stream.js";
import { SKIP_TURN } from "./tools.js";

/** The `reason` the talker gives `skip_turn`. */
export const SKIP_TURN_REASON = "nothing new to say";

/**
 * What kind of silence the request's last item is: ElevenLabs' `...` (`silence`), the output of a
 * `skip_turn` call (`skipped`), or neither (null: a normal turn).
 */
export function silenceOf(items: readonly Record<string, unknown>[]): "silence" | "skipped" | null {
  const last = items.at(-1);
  if (!last) return null;
  if (last.type === "function_call_output") {
    const id = last.call_id;
    const skip = items.some((i) => i.type === "function_call" && i.name === SKIP_TURN && (i.call_id ?? i.id) === id);
    return typeof id === "string" && skip ? "skipped" : null;
  }
  return last.role === "user" && isSilenceText(textOf(last.content)) ? "silence" : null;
}

/** Whether ElevenLabs offers its `skip_turn` tool in this request (`tools`, Responses or chat shape). */
export function offersSkipTurn(body: unknown): boolean {
  const tools = isRecord(body) && Array.isArray(body.tools) ? body.tools : [];
  return tools.some(
    (t) => isRecord(t) && (t.name === SKIP_TURN || (isRecord(t.function) && t.function.name === SKIP_TURN)),
  );
}

/**
 * Answers a turn with silence and completes the stream: `skip_turn` as a function call (reason
 * {@link SKIP_TURN_REASON}) when `skipTurn`, else nothing but the response's start and end.
 */
export function answerSilence(writer: ResponsesWriter, o: { skipTurn: boolean; callId: string }): void {
  if (o.skipTurn)
    writer.handBack({ id: o.callId, name: SKIP_TURN, arguments: JSON.stringify({ reason: SKIP_TURN_REASON }) });
  writer.complete({ inputTokens: 0, outputTokens: 0 });
}
