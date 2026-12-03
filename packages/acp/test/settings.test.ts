// The approvals choice every ACP harness plugin shows (design §4.4; settings-simplify §5).
import { describe, expect, it } from "vitest";

import { settingsSchemaSchema } from "@polvo/kernel";

import { APPROVALS_KEY, approvalsFromSettings, approvalsSettingsField } from "../src/index.js";

describe("the approvals field", () => {
  it("sits under Advanced, keeps its key and defaults to asking", () => {
    const field = approvalsSettingsField();
    expect(field).toMatchObject({ key: APPROVALS_KEY, kind: "select", default: "ask", advanced: true });
    expect(settingsSchemaSchema.safeParse({ fields: [field] }).success).toBe(true);
  });

  it("is ask unless auto is chosen", () => {
    expect(approvalsFromSettings({})).toBe("ask");
    expect(approvalsFromSettings({ approvals: "auto" })).toBe("auto");
    expect(approvalsFromSettings({ approvals: "nonsense" })).toBe("ask");
  });
});
