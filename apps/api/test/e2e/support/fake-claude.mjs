#!/usr/bin/env node
// A stand-in for the `claude` binary, for the process-level e2e test (POLVO_CLAUDE_BIN points
// here). It answers the probe like a signed-in CLI and replays a recorded reply (plugin-claude's
// fixture, so the bytes are the real CLI's). A prompt containing `[hang:<dir>]` prints the start
// of the stream, starts a child in the same process group, writes both pids to <dir>/pids, and
// never ends: the run that a crash interrupts.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const out = (line) => process.stdout.write(`${line}\n`);

if (argv[0] === "--version") {
  out("2.1.322 (Claude Code)");
  process.exit(0);
}
if (argv[0] === "auth" && argv[1] === "status") {
  out(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" }));
  process.exit(0);
}

const stdin = await new Promise((resolve) => {
  let data = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (data += c));
  process.stdin.on("end", () => resolve(data));
  process.stdin.on("error", () => resolve(data));
});

const flag = (name) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const session = flag("--session-id") ?? flag("--resume") ?? "00000000-0000-4000-8000-000000000000";
const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, "../../../../../packages/plugins/claude/test/fixtures/reply.jsonl");
const RECORDED = "7a8bc3af-d247-4cc6-a122-60bde9034610";
const lines = readFileSync(fixture, "utf8")
  .split("\n")
  .filter((l) => l.trim() !== "")
  .map((l) => l.replaceAll(RECORDED, session).replaceAll("/work/wt", process.cwd()));

const hang = /\[hang:([^\]]+)\]/.exec(stdin);
if (hang) {
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  writeFileSync(path.join(hang[1], "pids"), `${process.pid}\n${child.pid}\n`);
  out(lines[0]);
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}

for (const line of lines) out(line);
