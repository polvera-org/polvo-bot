import { errorMessage } from "@polvo/base";

import { dbConfigFrom } from "./config.js";
import { openDatabase } from "./lifecycle.js";
import { migrateAll } from "./pg/migrate.js";
import type { MigrateLogger } from "./pg/migrate.js";

/**
 * `pnpm --filter @polvo/db db:migrate`: the configured database (`POLVO_DB`, `DATABASE_URL`, or
 * SQLite under `POLVO_DATA_DIR`, as the API reads them) brought to current. Postgres: landlord,
 * then every space schema. SQLite: opening migrates the landlord; each space file migrates when it
 * is next opened. The one place in this package that reads the environment.
 */
const logger: MigrateLogger = { warn: (obj, msg) => console.warn(msg, obj) };

async function main(): Promise<string> {
  // eslint-disable-next-line polvo/no-process-env -- a dev bin: the process entry reads its env
  const cfg = dbConfigFrom(process.env);
  if (cfg.kind === "sqlite") {
    await openDatabase(cfg).close();
    return "migrations applied (landlord; each space when it is next opened)";
  }
  const { spaces } = await migrateAll(cfg.url, { logger });
  return `migrations applied (landlord + ${spaces} space${spaces === 1 ? "" : "s"})`;
}

main()
  .then((done) => {
    console.log(done);
  })
  .catch((err: unknown) => {
    console.error("migration failed:", errorMessage(err));
    process.exitCode = 1;
  });
