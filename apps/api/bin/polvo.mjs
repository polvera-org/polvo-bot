#!/usr/bin/env node
// `polvo`: the host's ops commands (reset a password, run migrations). Built output only:
// run `pnpm --filter @polvo/api build` first, or use `pnpm --filter @polvo/api polvo` in development.
import { main } from "../dist/ops/cli.js";

process.exitCode = await main(process.argv.slice(2), process.env);
