// Which databases the run's template database may be made beside (test/support/global-db.ts).
import { describe, expect, it } from "vitest";

import { templateAllowed } from "./support/global-db.js";

describe("templateAllowed", () => {
  it("takes the names CI, the homelab check and tests use", () => {
    for (const name of ["polvo_ci", "polvo_check_ci-speed", "polvo_test", "polvo_api_test", "TEST", "ci"]) {
      expect(templateAllowed(name), name).toBe(true);
    }
  });

  it("refuses the live database and any name that does not say test, ci or check", () => {
    for (const name of ["polvo", "POLVO", "postgres", "polvo_api", "production", ""]) {
      expect(templateAllowed(name), name).toBe(false);
    }
  });
});
