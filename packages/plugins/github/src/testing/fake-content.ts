// The fake GitHub's file and issue reads: `GET /contents/:path` (from git at a ref when there is a
// bare repository) and `GET /issues/:n` (a PR answers as an issue, with `pull_request` set); a
// bare repository made with one commit on `main`, and a push of files to any of its branches.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { commitFiles, runGit } from "./fake-git.js";
import type { FakeRepo } from "./fake-github-types.js";

/**
 * A file's text: with a bare repository and a ref, git's blob at that ref; else the test's `files`
 * (the default branch). Null: no such file.
 */
export function fileAt(
  repo: FakeRepo,
  bare: string | null,
  path: string,
  ref: string | null,
): string | null {
  if (ref && bare && existsSync(bare)) {
    const r = spawnSync("git", ["--git-dir", bare, "cat-file", "blob", `${ref}:${path}`], {
      encoding: "utf8",
    });
    return r.status === 0 ? r.stdout : null;
  }
  return repo.files?.[path] ?? null;
}

/** `GET /issues/:n`'s answer, or null (404). `url`: the fake's base. */
export function issueAnswer(
  repo: FakeRepo,
  n: number,
  url: string,
): Record<string, unknown> | null {
  const pr = repo.pulls.find((p) => p.number === n);
  const html_url = `${url}/${repo.full_name}/${pr ? "pull" : "issues"}/${n}`;
  if (pr)
    return {
      number: n,
      title: pr.title,
      body: pr.body ?? "",
      user: pr.user,
      author_association: "CONTRIBUTOR",
      state: pr.state ?? "open",
      html_url,
      pull_request: { url: html_url },
    };
  const known = repo.issues?.[n];
  if (!known) return null;
  return {
    number: n,
    title: known.title,
    body: known.body ?? "",
    user: known.user,
    state: known.state ?? "open",
    html_url,
    ...(known.author_association ? { author_association: known.author_association } : {}),
  };
}

/** Commits `files` (a null one deleted) on `branch` of `bare`, made from `main` when missing; answers the tip. */
export function pushToBranch(
  bare: string,
  branch: string,
  files: Record<string, string | null>,
  message: string,
): string {
  const work = mkdtempSync(join(tmpdir(), "fake-github-work-"));
  try {
    runGit(work, "clone", "-q", bare, ".");
    const known =
      spawnSync("git", ["--git-dir", bare, "rev-parse", "--verify", "-q", `refs/heads/${branch}`])
        .status === 0;
    runGit(work, "checkout", "-q", "-B", branch, known ? `origin/${branch}` : "origin/main");
    const sha = commitFiles(work, files, message);
    runGit(work, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
    return sha;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** A new bare repository at `bare`, served over smart HTTP, with one commit on `main`. */
export function initBare(bare: string, fullName: string): void {
  mkdirSync(bare, { recursive: true });
  runGit(bare, "init", "-q", "--bare", "-b", "main");
  runGit(bare, "config", "http.receivepack", "true");
  const work = mkdtempSync(join(tmpdir(), "fake-github-work-"));
  try {
    runGit(work, "init", "-q", "-b", "main");
    commitFiles(work, { "README.md": `# ${fullName}\n` }, "Initial commit");
    runGit(work, "push", "-q", bare, "HEAD:refs/heads/main");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
