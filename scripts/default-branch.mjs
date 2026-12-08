// The repository's default branch: the current version branch (`v0.5.0`), which feature branches
// are cut from, pull requests go into, and the local checks compare with
// (docs/plans/prerelease-channel.design.md, section 8.3). There is no `dev` branch any more.
//
//   node scripts/default-branch.mjs        prints it, e.g. v0.5.0; exit 1 when it cannot tell
//
// Where it comes from, first answer wins:
//   1. POLVO_BASE_BRANCH, when set (the folder's base branch: the agent pre-push hook's name);
//   2. `git ls-remote --symref origin HEAD`: the remote's default branch as GitHub says it now;
//   3. the local refs/remotes/origin/HEAD: offline only, and stale once the default branch moves
//      (`git remote set-head origin -a` updates it after each release).
// A name that is not a plain branch name is never returned (nor passed on to git): from the
// environment it is an error, from git the next source is asked.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** A plain branch name: no leading dash, no "..", no spaces or control characters. */
const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]+(?<![./])$/;

/** How long one git call may take: a remote that does not answer must not hang a check. */
export const GIT_TIMEOUT_MS = 15_000;

/** `git <args>` in a folder: its stdout, or a throw on a non-zero exit or after `timeout` ms. */
export function gitIn(cwd, { timeout = GIT_TIMEOUT_MS } = {}) {
  return (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
    });
}

/** The default branch's name. `git(...args)` returns stdout and throws on failure. */
export function defaultBranch({ git, env = process.env, remote = "origin" }) {
  const fromEnv = env.POLVO_BASE_BRANCH;
  if (fromEnv) {
    if (!BRANCH_RE.test(fromEnv)) {
      throw new Error(`POLVO_BASE_BRANCH ${JSON.stringify(fromEnv)} is not a branch name`);
    }
    return fromEnv;
  }
  const sources = [
    () => {
      const line = git("ls-remote", "--symref", remote, "HEAD")
        .split("\n")
        .find((l) => l.startsWith("ref: refs/heads/") && l.endsWith("\tHEAD"));
      return line?.slice("ref: refs/heads/".length, -"\tHEAD".length);
    },
    () => {
      const ref = git("symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`).trim();
      const prefix = `refs/remotes/${remote}/`;
      return ref.startsWith(prefix) ? ref.slice(prefix.length) : undefined;
    },
  ];
  for (const source of sources) {
    let name;
    try {
      name = source();
    } catch {
      continue; // offline, no such remote, no origin/HEAD: ask the next one
    }
    if (name && BRANCH_RE.test(name)) return name;
  }
  throw new Error("cannot tell the default branch; pass --base");
}

function main() {
  try {
    process.stdout.write(`${defaultBranch({ git: gitIn(process.cwd()) })}\n`);
  } catch (err) {
    process.stderr.write(`default-branch: ${err instanceof Error ? err.message : err}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
