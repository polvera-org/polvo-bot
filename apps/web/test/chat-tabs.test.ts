import { describe, expect, it } from "vitest";

import { MAX_TABS, withoutTab, withTab } from "../src/routes/chat/tabs";

describe("chat tabs", () => {
  it("adds a chat at the end, once", () => {
    expect(withTab(["a"], "b")).toEqual(["a", "b"]);
    expect(withTab(["a", "b"], "a")).toEqual(["a", "b"]);
  });

  it("drops the oldest tab past the cap", () => {
    const full = Array.from({ length: MAX_TABS }, (_, i) => `t${i}`);
    const next = withTab(full, "new");
    expect(next).toHaveLength(MAX_TABS);
    expect(next[0]).toBe("t1");
    expect(next.at(-1)).toBe("new");
  });

  it("closes a tab", () => {
    expect(withoutTab(["a", "b", "c"], "b")).toEqual(["a", "c"]);
  });
});
