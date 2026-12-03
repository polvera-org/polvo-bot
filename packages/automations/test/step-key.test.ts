// A step's idempotency key: built and read back in one place (runner/step-key.ts).
import { describe, expect, it } from "vitest";

import { stepKey, stepOfKey } from "../src/index.js";

const RUN = "0b6f6a4e-8d4c-4c1e-9a52-2f0f2c1d9e11";

describe("a step's idempotency key", () => {
  it("reads back as the step that made it, a node id with a colon included", () => {
    expect(stepKey(RUN, "loop", 1)).toBe(`${RUN}:loop:1`);
    expect(stepOfKey(stepKey(RUN, "loop", 3))).toEqual({ automationRunId: RUN, nodeId: "loop", attempt: 3 });
    expect(stepOfKey(stepKey(RUN, "a:b", 2))).toEqual({ automationRunId: RUN, nodeId: "a:b", attempt: 2 });
  });

  it("is null for keys that are not a step's", () => {
    for (const key of [null, undefined, "", `${RUN}:card`, `${RUN}:ask:`, `${RUN}::1`, ":ask:1", "test:ask", `${RUN}:ask:x`])
      expect(stepOfKey(key), String(key)).toBeNull();
  });
});
