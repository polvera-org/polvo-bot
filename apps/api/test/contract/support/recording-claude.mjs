#!/usr/bin/env node
// A stand-in `claude` that keeps a record of what the real Claude plugin handed it, then answers
// like `../../e2e/support/fake-claude.mjs` (it imports it). The record is what the CLI would have
// read: the agent's instructions (`--append-system-prompt-file`) and every skill in the plugin
// directory (`--plugin-dir`, `skills/<name>/SKILL.md`), copied before the plugin removes the run's
// files. `POLVO_RECORD_DIR` is set by the wrapper script the test writes (the harness passes the
// CLI a clean environment, so it cannot come from the server's).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const flag = (name) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const recordDir = process.env.POLVO_RECORD_DIR;

if (recordDir && argv.includes("-p")) {
  const pluginDir = flag("--plugin-dir");
  const instructionsFile = flag("--append-system-prompt-file");
  const skills = {};
  if (pluginDir && existsSync(path.join(pluginDir, "skills"))) {
    for (const name of readdirSync(path.join(pluginDir, "skills")))
      skills[name] = readFileSync(path.join(pluginDir, "skills", name, "SKILL.md"), "utf8");
  }
  const record = {
    argv,
    instructions: instructionsFile ? readFileSync(instructionsFile, "utf8") : null,
    pluginManifest: pluginDir && existsSync(path.join(pluginDir, ".claude-plugin", "plugin.json"))
      ? JSON.parse(readFileSync(path.join(pluginDir, ".claude-plugin", "plugin.json"), "utf8"))
      : null,
    skills,
  };
  mkdirSync(recordDir, { recursive: true });
  const session = flag("--session-id") ?? flag("--resume") ?? "unknown";
  writeFileSync(path.join(recordDir, `${Date.now()}-${session}.json`), JSON.stringify(record, null, 2));
}

// The plugin's "Try it" asks for one JSON result (`--output-format json`), not a stream.
const format = flag("--output-format");
if (format === "json") {
  process.stdout.write(`${JSON.stringify({ type: "result", is_error: false, result: "ok", total_cost_usd: 0.0001 })}\n`);
} else {
  await import("../../e2e/support/fake-claude.mjs");
}
