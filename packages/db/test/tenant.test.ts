import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { SCHEMA_NAME_RE, schemaNameForSpace } from "../src/tenant.js";

describe("schemaNameForSpace", () => {
  it("derives space_<32 hex> and matches the regex", () => {
    const id = randomUUID();
    const name = schemaNameForSpace(id);
    expect(name).toBe(`space_${id.replace(/-/g, "")}`);
    expect(SCHEMA_NAME_RE.test(name)).toBe(true);
  });
  it("rejects non-uuid input", () => {
    expect(() => schemaNameForSpace('x"; DROP SCHEMA public; --')).toThrow();
    expect(() => schemaNameForSpace("abc")).toThrow();
  });
});
