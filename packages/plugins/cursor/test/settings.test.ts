// Cursor's settings page: what sits under Advanced (settings-simplify §5). Keys, defaults and
// stored values are unchanged; only where the page draws each field.
import { describe, expect, it } from "vitest";

import { settingsSchemaSchema } from "@polvo/kernel";

import { createCursorPlugin } from "../src/plugin.js";

describe("settings under Advanced", () => {
  it("tucks only what an engineer sets, and stays a valid settings form", () => {
    const fields = createCursorPlugin().manifest.settings!.fields;
    expect(fields.filter((f) => f.advanced).map((f) => f.key)).toEqual(["binaryPath","defaultModel","estimateFactor","subscriptionMaxTurns","subscriptionTimeoutMin","extraAllowedCommands","continueChats","appTools"]);
    expect(settingsSchemaSchema.safeParse({ fields }).success).toBe(true);
  });
});
