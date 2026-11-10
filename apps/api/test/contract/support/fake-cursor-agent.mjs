#!/usr/bin/env node
// A stand-in `cursor-agent`: installed, not signed in (what this Mac has until `cursor-agent login`).
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  process.stdout.write("2025.09.12-fake\n");
  process.exit(0);
}
if (argv[0] === "status") {
  process.stdout.write("Not logged in\n");
  process.exit(0);
}
process.stderr.write("Authentication required. Please run 'cursor-agent login' first.\n");
process.exit(1);
