// ElevenLabs' Responses input as the fast model's messages, and the turn key (voice calls plan §6).
import { describe, expect, it } from "vitest";

import { POLVO_DONE, turnKeyOf } from "../src/index.js";
import { inputOf, toMessages } from "../src/talker/convert.js";

describe("toMessages", () => {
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
      content: "(no words from the owner: work you handed off just came back)",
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
