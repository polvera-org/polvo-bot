#!/usr/bin/env node
// `polvo`: the host's ops commands (reset a password, run migrations). Built output only:
// run `pnpm --filter @polvo/api build` first, or use `pnpm --filter @polvo/api polvo` in development.
import path from "node:path";
import { fileURLToPath } from "node:url";

import { main } from "../dist/ops/cli.js";
import { loadEnvFile } from "../dist/ops/env-file.js";

// Run by hand, the command has no environment: read the server's own `.env` (next to this
// package). Values the shell set are never overwritten, and the database is one setting: when the
// shell set POLVO_DB or DATABASE_URL, neither comes from the file (src/ops/env-file.ts).
loadEnvFile(process.env, path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env"));

process.exitCode = await main(process.argv.slice(2), process.env);
