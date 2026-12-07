// Test fixtures: every repository lives under a fresh temp directory, removed after the suite.
// No remote ever leaves this machine: "remotes" are local bare repositories.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createLocalLauncher } from "@polvo/kernel/harness";

import { createWorkspaces, type CheckoutRef, type Workspaces } from "../src/index.js";

const IDENT = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

const plainGit = (cwd: string, args: string[]) =>
  spawnSync("git", ["-c", "protocol.file.allow=always", ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...IDENT },
    encoding: "utf8",
  });

/** Plain git for fixtures and assertions (the test's own trusted calls). */
export function sh(cwd: string, ...args: string[]): string {
  const r = plainGit(cwd, args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** As `sh`, for a call that is meant to fail (a merge that conflicts): its exit status. */
export function shStatus(cwd: string, ...args: string[]): number | null {
  return plainGit(cwd, args).status;
}

export interface Fixture {
  tmp: string;
  data: string;
  /** The owner's repository (a local path workspace). */
  owner: string;
  /** A bare repository standing in for GitHub. */
  remote: string;
  ws: Workspaces;
  cleanup(): void;
}

export function makeFixture(o: { ws?: Parameters<typeof createWorkspaces>[0] } = {}): Fixture {
  const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-ws-test-")));
  const data = path.join(tmp, "data");
  mkdirSync(data);
  const owner = path.join(tmp, "owner");
  mkdirSync(owner);
  sh(owner, "init", "-q", "-b", "main");
  writeFileSync(path.join(owner, "README.md"), "hello\n");
  mkdirSync(path.join(owner, "src"));
  writeFileSync(path.join(owner, "src", "app.ts"), "export const a = 1;\n");
  writeFileSync(path.join(owner, ".gitignore"), "node_modules/\n");
  sh(owner, "add", "-A");
  sh(owner, "commit", "-q", "-m", "init");
  const remote = path.join(tmp, "remote.git");
  sh(tmp, "clone", "-q", "--bare", owner, remote);
  sh(owner, "remote", "add", "origin", "https://user:secret-token@github.com/acme/app.git");
  const ws = createWorkspaces({ dataDir: data, allowLocalRemotes: true, ...o.ws });
  return {
    tmp,
    data,
    owner,
    remote,
    ws,
    cleanup: () => rmSync(tmp, { recursive: true, force: true }),
  };
}

let n = 0;

/** Mirror the owner's repository once per fixture. */
export async function mirrorOf(f: Fixture): Promise<string> {
  const mirrorPath = path.join(f.data, "repos", "space1", "ws1.git");
  mkdirSync(path.dirname(mirrorPath), { recursive: true });
  if (!existsSync(mirrorPath)) {
    await f.ws.createMirror({ source: { kind: "path", path: f.owner }, mirrorPath, gid: null });
  }
  return mirrorPath;
}

export async function newCheckout(
  f: Fixture,
  extra: { memory?: { agentSlug: string; dir: string; knowledgeDir?: string } } = {},
): Promise<CheckoutRef> {
  const mirrorPath = await mirrorOf(f);
  const slug = `task-${++n}`;
  const checkoutPath = path.join(f.data, "checkouts", "space1", `s${n}`);
  const r = await f.ws.createCheckout({
    mirrorPath,
    checkoutPath,
    baseBranch: "main",
    slug,
    runAs: null,
    ...extra,
  });
  return {
    mirrorPath,
    checkoutPath: r.checkoutPath,
    branch: r.branch,
    baseSha: r.baseSha,
    runAs: null,
  };
}

/** An executable script that records it ran by creating `marker`. */
export function evilScript(file: string, marker: string): void {
  writeFileSync(file, `#!/bin/sh\necho ran >> '${marker}'\ncat\n`);
  chmodSync(file, 0o755);
}

export const OWNER = { name: "Owner", email: "owner@example.com" };

/**
 * A stand-in for setpriv that drops nothing: it runs what follows `--` as the test's own user. The
 * first time a run-user git call moves a copy's files (`read-tree -m -u`), it runs `first` before:
 * a shell snippet that may fail the call (`exit 1`) or change something meanwhile.
 */
function setprivOnFirstMove(dir: string, first: string): string {
  const bin = path.join(dir, "setpriv");
  const mark = path.join(dir, "moved");
  writeFileSync(
    bin,
    [
      "#!/bin/sh",
      'while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done',
      "shift",
      'case " $* " in',
      `  *" read-tree -m -u "*) if [ ! -e '${mark}' ]; then : > '${mark}'; ${first}; fi ;;`,
      "esac",
      'exec "$@"',
      "",
    ].join("\n"),
  );
  chmodSync(bin, 0o755);
  return bin;
}

/**
 * `c` as the test's own user, through a setpriv stand-in that acts on the first file move: `fail`
 * makes it fail, `{ moveBranchTo }` points the copy's branch in the mirror at that commit first
 * (another writer moving the branch while a sync moves files).
 */
export function onFirstMove(
  f: Fixture,
  c: CheckoutRef,
  what: "fail" | { moveBranchTo: string },
): { ws: Workspaces; ref: CheckoutRef; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "polvo-setpriv-"));
  const first =
    what === "fail"
      ? "exit 1"
      : `env -i PATH="$PATH" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git --git-dir='${c.mirrorPath}' update-ref 'refs/heads/${c.branch}' '${what.moveBranchTo}' || exit 99`;
  const ws = createWorkspaces({
    dataDir: f.data,
    allowLocalRemotes: true,
    launcher: createLocalLauncher({ bins: { setpriv: setprivOnFirstMove(dir, first) } }),
  });
  const runAs = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
  return { ws, ref: { ...c, runAs }, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
