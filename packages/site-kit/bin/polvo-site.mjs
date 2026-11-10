#!/usr/bin/env node
// The `polvo-site` command. Put this folder on the harness PATH, or call it by absolute path.
import { runCli } from "../dist/cli.js";

process.exitCode = await runCli(process.argv.slice(2));
