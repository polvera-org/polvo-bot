#!/usr/bin/env node
// Run INSIDE the development stack's workspace container as a pool uid, by
// `node scripts/dev-stack.mjs check` (and at every start). Fails (exit 1) when that run user:
//   - finds anything under the mount beyond the allowlist dev-stack wrote (dev-stack-mounts.mjs,
//     checkShape), or sees one of the probes dev-stack planted in the checkout just before;
//   - can read the environment of a process of another uid (the API's holds the stack's secrets);
//   - finds a node compile cache folder in /tmp that is not root's (dev-harness review M2);
// or when node, pnpm or git do not run for it. Prints one line per check, never a value.
//
//   node dev-stack-check.mjs [<mount> [<probe path>...]]      default /opt/polvo/current
import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { checkShape } from "./dev-stack-mounts.mjs";

const root = process.argv[2] ?? "/opt/polvo/current";
const probes = process.argv.slice(3);
const uid = process.getuid();
let failed = false;
const line = (ok, s) => {
  if (!ok) failed = true;
  process.stdout.write(`  ${ok ? "pass" : "FAIL"}  ${s}\n`);
};

const problems = checkShape(root, probes);
line(
  problems.length === 0,
  `uid ${uid} sees only the allowlist under ${root}${probes.length ? `, none of ${probes.length} planted probes` : ""}`,
);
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

// Node keeps its compile cache in $TMPDIR/node-compile-cache/<version>-<uid>/: whoever owns that
// folder decides what every other uid's node loads as code cache. The entrypoint makes it root's.
let cache = null;
try {
  cache = lstatSync("/tmp/node-compile-cache");
} catch {
  /* absent: node then makes one per uid, and the next uid fails */
}
line(
  cache !== null && cache.isDirectory() && cache.uid === 0 && (cache.mode & 0o022) === 0,
  "/tmp/node-compile-cache belongs to root and no one else can write it",
);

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
