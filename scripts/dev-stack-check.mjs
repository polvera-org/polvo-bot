#!/usr/bin/env node
// Run INSIDE the development stack's workspace container as a pool uid, by
// `node scripts/dev-stack.mjs check` (and at every start). Fails (exit 1) when that run user can:
//   - read a secret-looking file or list a tool-state folder of the mounted checkout
//     (dev-stack-secrets.mjs, checkSecrets);
//   - read the environment of a process of another uid (the API's holds the stack's secrets);
// or when node, pnpm or git do not run for it. Prints one line per check, never a value.
//
//   node dev-stack-check.mjs [<checkout>]      default /opt/polvo/current
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { checkSecrets } from "./dev-stack-secrets.mjs";

const root = process.argv[2] ?? "/opt/polvo/current";
const uid = process.getuid();
let failed = false;
const line = (ok, s) => {
  if (!ok) failed = true;
  process.stdout.write(`  ${ok ? "pass" : "FAIL"}  ${s}\n`);
};

const problems = checkSecrets(root);
line(problems.length === 0, `uid ${uid} reads no secret through the checkout mount (${root})`);
for (const p of problems) process.stdout.write(`        ${p}\n`);

// Other uids' environments: the API (polvo) and the entrypoint (root) carry the secrets.
const leaked = [];
for (const pid of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
  let owner;
  try {
    owner = Number(/^Uid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]);
  } catch {
    continue; // gone
  }
  if (owner === uid) continue;
  try {
    if (readFileSync(`/proc/${pid}/environ`).length) leaked.push(`pid ${pid} (uid ${owner})`);
  } catch {
    /* refused: the wall holds */
  }
}
line(leaked.length === 0, `uid ${uid} reads no other uid's environment`);
for (const p of leaked) process.stdout.write(`        ${p}\n`);

for (const [cmd, args] of [
  ["node", ["--version"]],
  ["pnpm", ["--version"]],
  ["git", ["--version"]],
]) {
  try {
    const v = execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
    });
    line(true, `${cmd} ${v.trim()}`);
  } catch (err) {
    line(
      false,
      `${cmd} does not run as uid ${uid}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
  }
}

process.exitCode = failed ? 1 : 0;
