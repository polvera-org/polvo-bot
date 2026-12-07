// The fake GitHub's git helpers: git with no user or system config, and a commit of given files.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** git with no user or system config, as a fixed author. Throws on failure. */
export function runGit(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "dev",
      GIT_AUTHOR_EMAIL: "dev@example.invalid",
      GIT_COMMITTER_NAME: "dev",
      GIT_COMMITTER_EMAIL: "dev@example.invalid",
    },
  });
  if (r.status !== 0) throw new Error(`fake GitHub: git ${args[0]} failed: ${r.stderr}`);
  return r.stdout.trim();
}

/** Writes the files in a work tree (a null one is deleted) and commits them; answers the new sha. */
export function commitFiles(work: string, files: Record<string, string | null>, message: string): string {
  for (const [rel, body] of Object.entries(files)) {
    const file = join(work, rel);
    if (body === null) {
      rmSync(file, { force: true });
      continue;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  runGit(work, "add", "-A");
  runGit(work, "commit", "-q", "--allow-empty", "-m", message);
  return runGit(work, "rev-parse", "HEAD");
}
