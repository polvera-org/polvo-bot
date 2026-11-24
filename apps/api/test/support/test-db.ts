// Test-side half of ./global-db.ts: creates a test file's database from the run's template.
import { createDatabase } from "@polvo/db/testing";
import { inject } from "vitest";

/**
 * Creates `name` on the test server `adminUrl` names: a copy of the run's template when there is
 * one (already migrated: `migrated` is true), else an empty database.
 */
export async function createTestDatabase(adminUrl: string, name: string): Promise<{ migrated: boolean }> {
  let template: string | null = null;
  try {
    template = inject("polvoTemplateDb");
  } catch {
    // Not under the runner's globalSetup (a config without it): no template.
  }
  await createDatabase(adminUrl, name, template ?? undefined);
  return { migrated: template !== null };
}
