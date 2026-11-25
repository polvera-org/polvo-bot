// The plugin's refusals are typed: a code to branch on, the same message as before.
import { CodedError } from "@polvo/base";
import { describe, expect, it } from "vitest";

import { ClaudeError } from "../src/index.js";
import { computerBin } from "../src/harness.js";

describe("ClaudeError", () => {
  it("a computer run's binary outside the harness folder is refused as bad_path", () => {
    let thrown: unknown;
    try {
      computerBin("/home/polvo/.local/bin/claude", undefined);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ClaudeError);
    expect(thrown).toBeInstanceOf(CodedError);
    expect([(thrown as ClaudeError).name, (thrown as ClaudeError).code]).toEqual([
      "ClaudeError",
      "bad_path",
    ]);
    expect((thrown as Error).message).toMatch(/starts the CLI from .* only/);
  });
});
