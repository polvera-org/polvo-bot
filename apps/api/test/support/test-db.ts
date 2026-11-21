// Test-side half of ./global-db.ts: creates a test file's database from the run's template.
import type pg from "pg";
import { inject } from "vitest";

/**
 * Creates `name` on the test server: a copy of the run's template when there is one (already
 * migrated: `migrated` is true), else an empty database. Retries a copy that collides with a
 * connection still closing on the template.
 */
export async function createTestDatabase(c: pg.Client, name: string): Promise<{ migrated: boolean }> {
  let template: string | null = null;
  try {
    template = inject("polvoTemplateDb");
  } catch {
    // Not under the runner's globalSetup (a config without it): no template.
  }
  if (!template) {
    await c.query(`create database ${name}`);
    return { migrated: false };
  }
  for (let attempt = 1; ; attempt++) {
    try {
      await c.query(`create database ${name} template ${template}`);
      return { migrated: true };
    } catch (err) {
      // 55006 object_in_use: "source database is being accessed by other users".
      if ((err as { code?: string }).code !== "55006" || attempt >= 5) throw err;
      await new Promise((r) => setTimeout(r, 200 * attempt));
    }
  }
}
