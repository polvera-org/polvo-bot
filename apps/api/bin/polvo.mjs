#!/usr/bin/env node
// `polvo`: the host's ops commands (reset a password, run migrations). Built output only:
// run `pnpm --filter @polvo/api build` first, or use `pnpm --filter @polvo/api polvo` in development.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { main } from "../dist/ops/cli.js";

// Run by hand, the command has no environment: read the server's own `.env` (next to this
// package) unless the caller already set the database. Values already set are never overwritten.
const envFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (!process.env.POLVO_DB && !process.env.DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);

process.exitCode = await main(process.argv.slice(2), process.env);
