#!/usr/bin/env node
// A stand-in for a harness CLI. It replays a recorded JSONL fixture on stdout, so an adapter is
// tested against real bytes without the real binary. Ported from agentd's fake-claude.mjs and made
// CLI-agnostic: everything is driven by env, which an adapter passes through from RunRequest.env.
//
//   FAKE_CLI_FIXTURE       path of the JSONL file to replay (required unless the scenario is "echo")
//   FAKE_CLI_SCENARIO      replay (default) | junk | crash | hang | stubborn | echo
//     replay    print every line, exit 0
//     junk      the same, with garbage, blank and non-object lines around and inside
//     crash     print FAKE_CLI_LINES lines (default 1), write to stderr, exit FAKE_CLI_EXIT_CODE (default 3)
//     hang      print FAKE_CLI_LINES lines (default 1), start a child in the same process group, sleep for ever
//     stubborn  like hang, and both processes ignore SIGTERM (only SIGKILL ends them)
//     echo      print nothing but what FAKE_CLI_ECHO_FILE gets, exit 0
//   FAKE_CLI_ECHO_FILE     write {argv, stdin, env, cwd} there as JSON before anything else
//   FAKE_CLI_REPLACE       JSON object {"from": "to"}; every occurrence in a line is replaced. The
//                          value "@flag:--session-id" means "the argument after --session-id"; several
//                          flags may be given, "@flag:--resume|--session-id", and the first present wins.
//   FAKE_CLI_DELAY_MS      pause between lines
//   FAKE_CLI_PIDFILE       hang and stubborn write "<pid>\n<child pid>\n" there
//   FAKE_CLI_STDERR        text for stderr in the crash scenario (default "boom: something broke")
import { readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";

const argv = process.argv.slice(2);
const env = process.env;
const scenario = env.FAKE_CLI_SCENARIO ?? "replay";
const out = (line) => process.stdout.write(`${line}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const stdin = await new Promise((resolve) => {
  let data = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => {
    data += c;
  });
  process.stdin.on("end", () => resolve(data));
  process.stdin.on("error", () => resolve(data));
});

if (env.FAKE_CLI_ECHO_FILE) {
  writeFileSync(env.FAKE_CLI_ECHO_FILE, JSON.stringify({ argv, stdin, env, cwd: process.cwd() }));
}
if (scenario === "echo") process.exit(0);

if (!env.FAKE_CLI_FIXTURE) {
  process.stderr.write("fake-cli: FAKE_CLI_FIXTURE is not set\n");
  process.exit(64);
}

const replacements = Object.entries(JSON.parse(env.FAKE_CLI_REPLACE ?? "{}")).flatMap(
  ([from, to]) => {
    if (!String(to).startsWith("@flag:")) return [[from, String(to)]];
    for (const flag of String(to).slice("@flag:".length).split("|")) {
      const at = argv.indexOf(flag);
      if (at !== -1 && argv[at + 1] !== undefined) return [[from, argv[at + 1]]];
    }
    return [];
  },
);
const lines = readFileSync(env.FAKE_CLI_FIXTURE, "utf8")
  .split("\n")
  .filter((l) => l.trim() !== "")
  .map((l) => replacements.reduce((acc, [from, to]) => acc.replaceAll(from, to), l));
const delayMs = Number(env.FAKE_CLI_DELAY_MS ?? 0);
const count = Number(env.FAKE_CLI_LINES ?? 1);

async function print(list) {
  for (const line of list) {
    out(line);
    if (delayMs > 0) await sleep(delayMs);
  }
}

if (scenario === "replay") {
  await print(lines);
} else if (scenario === "junk") {
  out("not json at all");
  out("");
  out("42");
  out('{"truncated":');
  await print(lines.slice(0, 1));
  out("null");
  out("[1,2,3]");
  await print(lines.slice(1));
} else if (scenario === "crash") {
  await print(lines.slice(0, count));
  process.stderr.write(`${env.FAKE_CLI_STDERR ?? "boom: something broke"}\n`);
  process.exit(Number(env.FAKE_CLI_EXIT_CODE ?? 3));
} else if (scenario === "hang" || scenario === "stubborn") {
  const stubborn = scenario === "stubborn";
  if (stubborn) process.on("SIGTERM", () => {});
  const ignore = stubborn ? "process.on('SIGTERM',()=>{});" : "";
  const child = spawn(process.execPath, ["-e", `${ignore}setInterval(()=>{},1000)`], {
    stdio: "ignore",
  });
  if (env.FAKE_CLI_PIDFILE) writeFileSync(env.FAKE_CLI_PIDFILE, `${process.pid}\n${child.pid}\n`);
  await print(lines.slice(0, count));
  setInterval(() => {}, 1000);
  await new Promise(() => {});
} else {
  process.stderr.write(`fake-cli: unknown scenario "${scenario}"\n`);
  process.exit(64);
}
