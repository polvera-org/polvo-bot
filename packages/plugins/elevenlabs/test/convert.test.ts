// ElevenLabs' Responses input as the fast model's messages, and the turn key (voice calls plan §6).
import { describe, expect, it } from "vitest";

import type { FastModelMessage } from "@polvo/kernel";

import { CUT_NOTE, MAX_INPUT_CHARS, POLVO_DONE, capMessages, ownerWordsOf, turnKeyOf } from "../src/index.js";
import { inputOf, toMessages } from "../src/talker/convert.js";

describe("toMessages", () => {
  it("leaves out turns of silence: ElevenLabs' `...` and the skip_turn calls that answered them", () => {
    const items = inputOf({
      input: [
        { role: "user", content: [{ type: "input_text", text: "Give me a moment" }] },
        { role: "assistant", content: [{ type: "output_text", text: "Sure." }] },
        { role: "user", content: [{ type: "input_text", text: "..." }] },
        { type: "function_call", call_id: "call_skip_1", name: "skip_turn", arguments: '{"reason":"nothing new to say"}' },
        { type: "function_call_output", call_id: "call_skip_1", output: "" },
        { role: "user", content: " \u2026 " },
        { role: "user", content: [{ type: "input_text", text: "Back... sorry" }] },
      ],
    });
    expect(toMessages(items)).toEqual([
      { role: "user", content: "Give me a moment" },
      { role: "assistant", content: "Sure." },
      { role: "user", content: "Back... sorry" },
    ]);
    // So the owner's last words for a hand-off never include them.
    expect(ownerWordsOf(toMessages(items))).toBe("Give me a moment Back... sorry");
  });

  it("reads text parts, a bare string, developer notes and function calls with their outputs", () => {
    expect(toMessages(inputOf({ input: "Hi" }))).toEqual([{ role: "user", content: "Hi" }]);
    const items = inputOf({
      input: [
        { role: "developer", content: "Be brief." },
        { role: "user", content: [{ type: "input_text", text: "Put a page up" }] },
        { role: "assistant", content: [{ type: "output_text", text: "Here it is." }] },
        { type: "function_call", call_id: "c1", name: "show_page", arguments: '{"title":"A"}' },
        { type: "function_call_output", call_id: "c1", output: "Shown." },
        { type: "something_else" },
        "not an item",
        { role: "user", content: "" },
      ],
    });
    expect(toMessages(items)).toEqual([
      { role: "system", content: "Be brief." },
      { role: "user", content: "Put a page up" },
      {
        role: "assistant",
        content: "Here it is.",
        toolCalls: [{ id: "c1", name: "show_page", arguments: '{"title":"A"}' }],
      },
      { role: "tool", toolCallId: "c1", content: "Shown." },
    ]);
  });

  it("mends a result without its call and a call without its result", () => {
    const items = inputOf({
      input: [
        { type: "function_call_output", call_id: "lost", output: { shown: true } },
        { type: "function_call", call_id: "c2", name: "close_card", arguments: "" },
      ],
    });
    expect(toMessages(items)).toEqual([
      { role: "system", content: 'A tool returned: {"shown":true}' },
      {
        role: "assistant",
        content: null,
        toolCalls: [{ id: "c2", name: "close_card", arguments: "{}" }],
      },
      { role: "tool", toolCallId: "c2", content: "(no result)" },
    ]);
  });

  it("reads the page's nudge as nobody speaking", () => {
    const [m] = toMessages(
      inputOf({ input: [{ role: "user", content: [{ type: "input_text", text: POLVO_DONE }] }] }),
    );
    expect(m).toEqual({
      role: "user",
      content: "(no words from the owner: news about work you handed off just came in)",
    });
  });
});

describe("turnKeyOf", () => {
  const items = [{ role: "user", content: "Hi" }];
  it("is the same for a retry and differs for the next turn or another call", () => {
    const key = turnKeyOf("conv_1", items);
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(turnKeyOf("conv_1", structuredClone(items))).toBe(key);
    expect(turnKeyOf("conv_1", [...items, { role: "assistant", content: "Hello." }])).not.toBe(key);
    expect(turnKeyOf("conv_2", items)).not.toBe(key);
  });
});

describe("capMessages (review-core SF-3)", () => {
  const said = (n: number, size: number): FastModelMessage => ({
    role: n % 2 ? "assistant" : "user",
    content: `${n}:`.padEnd(size, "x"),
  });
  const chars = (ms: FastModelMessage[]) =>
    ms.reduce(
      (n, m) =>
        n +
        (m.content?.length ?? 0) +
        (m.role === "assistant" ? (m.toolCalls ?? []).reduce((k, c) => k + c.name.length + c.arguments.length, 0) : 0),
      0,
    );

  it("keeps a conversation that fits as it is", () => {
    const ms = [said(0, 100), said(1, 100)];
    expect(capMessages(ms)).toBe(ms);
  });

  it("drops the oldest first, says so, and keeps the newest within the budget", () => {
    const ms = Array.from({ length: 40 }, (_, n) => said(n, 3000));
    const out = capMessages(ms);
    expect(out[0]).toEqual({ role: "system", content: CUT_NOTE });
    const kept = out.slice(1);
    expect(chars(kept)).toBeLessThanOrEqual(MAX_INPUT_CHARS);
    expect(kept).toHaveLength(16);
    expect(kept.at(-1)).toBe(ms.at(-1));
    expect(kept[0]).toBe(ms[24]);
  });

  it("never parts a tool call from its result", () => {
    const call: FastModelMessage = {
      role: "assistant",
      content: null,
      toolCalls: [{ id: "c1", name: "show_page", arguments: `{"markdown":"${"y".repeat(500)}"}` }],
    };
    const result: FastModelMessage = { role: "tool", toolCallId: "c1", content: "z".repeat(600) };
    const tail = said(9, 400);
    // The budget reaches into the result but not the call: both go.
    const both = capMessages([said(0, 50), call, result, tail], 400 + 600 + 100);
    expect(both.slice(1)).toEqual([tail]);
    // Room for the pair: both stay, in order.
    const kept = capMessages([said(0, 5000), call, result, tail], 2000);
    expect(kept.slice(1)).toEqual([call, result, tail]);
  });

  it("keeps the end of a newest message that is over the budget by itself", () => {
    const huge: FastModelMessage = { role: "user", content: `start${"x".repeat(1_000_000)}end` };
    const out = capMessages([said(0, 10), huge]);
    expect(out[0]).toEqual({ role: "system", content: CUT_NOTE });
    expect(out).toHaveLength(2);
    expect(chars(out.slice(1))).toBe(MAX_INPUT_CHARS);
    expect(out[1]!.content!.endsWith("end")).toBe(true);
  });
});
