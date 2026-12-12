// Runs the real `gh` on the host. `GH_TOKEN` exists only in that child. It runs in a temporary
// folder removed before this returns: never in the run's checkout, whose `.git` the agent writes
// (hooks, fsmonitor, filters would run here, as the API's user, with the token in their env). The
// folder holds a `.git` the host writes, naming only the granted repository and the run's branch,
// so `gh pr view` and `gh pr create` still find them.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOST, currentLauncher } from "@polvo/kernel/harness";

import type { HostGhInput } from "./broker.js";

export const GH_BIN = "/opt/polvo/agent/libexec/gh";

/** A `.git` with one remote and HEAD on `branch`. `repo` and `branch` are checked by the broker. */
async function writeRepo(dir: string, repo: string, branch: string): Promise<void> {
  const git = join(dir, ".git");
  await mkdir(join(git, "objects"), { recursive: true });
  await mkdir(join(git, "refs", "heads"), { recursive: true });
  await writeFile(join(git, "HEAD"), `ref: refs/heads/${branch}\n`);
  await writeFile(
    join(git, "config"),
    [
      "[core]",
      "\trepositoryformatversion = 0",
      "\tbare = false",
      '[remote "origin"]',
      `\turl = https://github.com/${repo}.git`,
      "\tfetch = +refs/heads/*:refs/remotes/origin/*",
      `[branch "${branch}"]`,
      "\tremote = origin",
      `\tmerge = refs/heads/${branch}`,
      "",
    ].join("\n"),
  );
}

export async function runGhOnHost(o: HostGhInput): Promise<{ code: number; stdout: string; stderr: string }> {
  const dir = await mkdtemp(join(tmpdir(), "polvo-gh-"));
  try {
    const home = join(dir, "home");
    const work = join(dir, "work");
    await mkdir(home, { mode: 0o700 });
    await mkdir(work, { mode: 0o700 });
    if (o.repo && o.branch) await writeRepo(work, o.repo, o.branch);
    const r = await currentLauncher().exec({
      label: "exec:gh",
      argv: [GH_BIN, ...o.args],
      env: {
        // The image's PATH. gh itself is an absolute path; this is what it uses to find git.
        PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        HOME: home,
        GH_CONFIG_DIR: home,
        GH_TOKEN: o.token,
        ...(o.repo ? { GH_REPO: o.repo } : {}),
        GH_PROMPT_DISABLED: "1",
        GH_NO_UPDATE_NOTIFIER: "1",
        GH_BROWSER: "false",
        GH_EDITOR: "false",
        GH_PAGER: "cat",
        LANG: "C.UTF-8",
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
      cwd: work,
      as: HOST,
      timeoutMs: 60_000,
      killGraceMs: 500,
      maxOutputBytes: 8 * 1024 * 1024,
      ...(o.stdin ? { input: o.stdin } : {}),
    });
    if (r.spawnError || r.unavailable) {
      return { code: 127, stdout: "", stderr: "gh is not available on this host\n" };
    }
    return {
      code: r.code ?? 1,
      stdout: Buffer.from(r.stdout).toString("utf8"),
      stderr: r.stderr,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
