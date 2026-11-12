import { afterEach, describe, expect, it } from "vitest";

import { reachableOrFail, skipOrFail, testDbRequired } from "../../../vitest.shared.js";

// The shared "skip or fail" switch every database helper uses (vitest.shared.ts). These cases
// change the variable and put back what CI (or the laptop) had set.
const ORIGINAL = process.env.POLVO_REQUIRE_TEST_DB;

function set(value: string | undefined): void {
  if (value === undefined) delete process.env.POLVO_REQUIRE_TEST_DB;
  else process.env.POLVO_REQUIRE_TEST_DB = value;
}

afterEach(() => set(ORIGINAL));

describe("POLVO_REQUIRE_TEST_DB", () => {
  it.each(["1", "true", "TRUE", "True", "yes", "YES", " yes "])("%j requires the database", (value) => {
    set(value);
    expect(testDbRequired()).toBe(true);
    expect(() => skipOrFail("No database. Suites skipped.")).toThrow(
      "No database. POLVO_REQUIRE_TEST_DB is set, so this fails instead of skipping.",
    );
  });

  it.each([undefined, "", "0", "false", "FALSE", "no", "No"])("%j lets the suites skip", (value) => {
    set(value);
    expect(testDbRequired()).toBe(false);
    expect(skipOrFail("No database. Suites skipped.")).toBe(false);
  });

  it.each(["on", "2", "required", "y"])("%j is refused instead of read as off", (value) => {
    set(value);
    expect(() => testDbRequired()).toThrow(/is not understood/);
  });

  it("a failing probe is one try and false when not required", async () => {
    set(undefined);
    let tries = 0;
    const ok = await reachableOrFail(() => {
      tries += 1;
      return Promise.reject(new Error("ECONNREFUSED"));
    }, "No database. Suites skipped.");
    expect(ok).toBe(false);
    expect(tries).toBe(1);
  });
});
