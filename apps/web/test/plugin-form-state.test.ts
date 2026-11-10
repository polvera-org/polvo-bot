import type { SettingsField } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { buildPatch, initialValues } from "../src/routes/plugins/formState";

const fields: SettingsField[] = [
  { key: "name", kind: "text", label: "Name", default: "claude" },
  { key: "count", kind: "number", label: "Count", default: 20 },
  { key: "on", kind: "toggle", label: "On", default: true },
  { key: "pick", kind: "select", label: "Pick", options: [{ value: "a", label: "A" }] },
  { key: "token", kind: "secret", label: "Token", credentialType: "api_key" },
];

describe("plugin settings form", () => {
  it("starts from the saved config, then the defaults, and never holds a secret", () => {
    expect(initialValues(fields, { count: 5 })).toEqual({
      name: "claude",
      count: "5",
      on: true,
      pick: "",
    });
  });

  it("sends the whole non-secret set, and only the secrets that were typed", () => {
    const { patch, issues } = buildPatch(
      fields,
      { name: " cl ", count: "7,5", on: false, pick: "" },
      { token: "  sk-x ", other: "" },
    );
    expect(issues).toEqual({});
    expect(patch.config).toEqual({ name: "cl", count: 7.5, on: false });
    expect(patch.secrets).toEqual({ token: "sk-x" });
  });

  it("catches a number that is not a number before asking the server", () => {
    const { issues } = buildPatch(fields, { name: "", count: "lots", on: true, pick: "" }, {});
    expect(issues).toEqual({ count: "Enter a number, like 20." });
  });
});
