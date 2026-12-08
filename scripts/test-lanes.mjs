// The serial test lane: test files that measure time or hold the machine's walls, and so run alone,
// after everything else, with no other test work beside them. Everything else is the parallel lane.
// `pnpm checks` (scripts/checks.mjs) and CI's test jobs (ci.yml, ci-scope.mjs) both read this list.
//
// To move a test to the serial lane: add its folder ("test/x/", trailing slash) or its file
// ("test/x.test.ts") to its package below, package-relative. Say why in a comment. A path here is
// both a vitest `--exclude` glob for the parallel lane and a vitest file filter for the serial
// lane, so keep it a plain folder or file, no wildcards.
//
//   node scripts/test-lanes.mjs exclude     the parallel lane's vitest flags (every package)
//   node scripts/test-lanes.mjs filters     the serial lane's vitest file filters (every package)
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Package name → its serial-lane paths, relative to the package folder. */
export const SERIAL = {
  "@polvo/engine": [
    // Sandbox.exec bounds and queue waits are wall-clock assertions; under CPU load they fail.
    "test/sandbox/",
    // The walls (setpriv, the per-uid firewall); they run for real only in the workspace
    // container (pnpm test:isolation) and skip elsewhere.
    "test/isolation/",
  ],
  "@polvo/api": ["test/isolation/"],
  "@polvo/web": [
    // The GitHub settings screens wait on several rounds of rendering with Testing Library's 1 s
    // default; under a loaded CPU (pnpm checks on 2 vCPU) one of them missed it, and passed alone.
    "test/github-settings.test.tsx",
    "test/github-token-setup.test.tsx",
  ],
  "@polvo/plugin-cursor": ["test/isolation/"],
};

/** Every serial path, once, sorted. */
export function serialPaths(serial = SERIAL) {
  return [...new Set(Object.values(serial).flat())].sort();
}

/** A serial path as a vitest exclude glob: a folder covers everything under it. */
export function excludeGlob(p) {
  return p.endsWith("/") ? `${p}**` : p;
}

/** The parallel lane's vitest flags for one package (`name`), or for all when `name` is omitted. */
export function parallelArgs(name, serial = SERIAL) {
  const paths = name === undefined ? serialPaths(serial) : (serial[name] ?? []);
  return paths.map((p) => `--exclude=${excludeGlob(p)}`);
}

/** The serial lane's vitest file filters for one package, or for all when `name` is omitted. */
export function serialArgs(name, serial = SERIAL) {
  return name === undefined ? serialPaths(serial) : [...(serial[name] ?? [])];
}

/** Whether a package has a serial lane. */
export function hasSerial(name, serial = SERIAL) {
  return (serial[name] ?? []).length > 0;
}

/**
 * Whether a package has a serial lane that matters outside the workspace container: a path other
 * than test/isolation/, whose walls run for real only there (pnpm test:isolation) and skip elsewhere.
 * CI's test jobs (ci-scope.mjs) run the serial lane only for these; the parallel lane still leaves
 * every serial path out.
 */
export function hasNonIsolationSerial(name, serial = SERIAL) {
  return (serial[name] ?? []).some((p) => p !== "test/isolation/");
}

/**
 * Whether a package-relative test file is in the serial lane of `name`. With `name` omitted: of any
 * package (CI passes the union of the paths to every package of a job).
 */
export function inSerial(file, name, serial = SERIAL) {
  const paths = name === undefined ? serialPaths(serial) : (serial[name] ?? []);
  return paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p));
}

function main() {
  const [cmd] = process.argv.slice(2);
  const out = { exclude: parallelArgs, filters: serialArgs }[cmd];
  if (!out) {
    process.stderr.write("usage: node scripts/test-lanes.mjs exclude|filters\n");
    process.exit(2);
  }
  process.stdout.write(`${out().join(" ")}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
