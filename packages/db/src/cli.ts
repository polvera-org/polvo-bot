import { migrateAll } from "./pg/migrate.js";

/**
 * `pnpm --filter @polvo/db db:migrate`: landlord, then every space schema, from an empty
 * database to current. The one place in this package that reads the environment.
 */
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

migrateAll(url)
  .then(({ spaces }) => {
    console.log(`migrations applied (landlord + ${spaces} space${spaces === 1 ? "" : "s"})`);
  })
  .catch((err: unknown) => {
    console.error("migration failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
