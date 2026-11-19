// What of the checkout the development stack hides from the container (scripts/dev-stack.mjs).
//
// The development stack bind-mounts this repository read-only at /opt/polvo/current. From macOS a
// bind mount keeps no owners (spike S1, item 5): every uid in the container reads every file of it,
// a run user (pool uid) included, whatever the mode on the Mac. So nothing secret may be readable
// through the mount. Three layers:
//
//   1. The stack's own secrets never live in the checkout: dev-stack writes them outside it
//      (POLVO_DEV_STACK_DIR) and compose passes them as environment (env_file), which a run user
//      cannot read (/proc/<pid>/environ of another uid).
//   2. Every secret-looking file of the checkout (`.env`, `*.env`, keys, token files: the same
//      names .dockerignore keeps out of the image) is covered by an empty read-only file, and every
//      tool-state folder (`.git`, `.dev`, `.claude`, `.cursor`) by an empty tmpfs no one but root
//      can enter. `maskOverride` writes those mounts as a compose override, fresh at every start.
//   3. `checkSecrets` runs inside the container as a pool uid (dev-stack-check.mjs) and fails when
//      it can read any secret-looking file or folder of the mount, so a file created after the
//      start, or a name the list below missed, is caught by `dev-stack check`.
//
// node_modules is neither masked nor scanned: it is installed from the lockfile, holds no secret
// of yours, and the run users need it (polvo-site runs vite from it).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** File names that hold secrets. Kept in step with the secrets block of the root .dockerignore. */
const SECRET_FILE = [
  /^\.env$/,
  /^\.env\..+$/,
  /^.+\.env$/,
  /^\.envrc$/,
  /^.+\.(pem|key|p12|pfx)$/,
  /^\.npmrc$/,
  /^\.netrc$/,
  /^\.git-credentials$/,
  /^\.pgpass$/,
  /^auth\.json$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(\..+)?$/,
];

/** Templates with placeholders only, tracked in git: left visible. */
const TEMPLATE = /\.(example|sample|template)$/;

/** Folders of tool state (git, the dev stack's logs, agent and editor settings), hidden whole. */
const STATE_DIRS = new Set([".git", ".dev", ".claude", ".cursor"]);

/** Never walked: installed, not written by a person. */
const SKIP_DIRS = new Set(["node_modules"]);

/** True when a file of this name is treated as a secret. */
export function isSecretName(name) {
  if (TEMPLATE.test(name)) return false;
  return SECRET_FILE.some((re) => re.test(name));
}

/** True when an entry of this name is hidden whole (a `.git` file of a worktree included). */
export function isStateName(name) {
  return STATE_DIRS.has(name);
}

/**
 * Walks `root` and returns what to cover, as paths relative to it: `files` (secret files, each
 * covered by an empty file) and `dirs` (secret or state folders, each covered by an empty tmpfs).
 * A `.git` that is a file (a worktree's) is a file. Symbolic links are listed by their own name and
 * never followed. Unreadable folders are skipped: the in-container check still scans what it can.
 */
export function findMasks(root) {
  const files = [];
  const dirs = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      const dir = e.isDirectory();
      if (isStateName(e.name) || isSecretName(e.name)) {
        (dir ? dirs : files).push(p);
        continue;
      }
      if (dir && !SKIP_DIRS.has(e.name)) walk(p);
    }
  };
  walk("");
  return { files: files.sort(), dirs: dirs.sort() };
}

/**
 * The compose override that covers every mask under `target` (the mount point of the checkout).
 * JSON is YAML, and it quotes any path safely. `emptyFile` is an empty file outside the checkout.
 */
export function maskOverride({ files, dirs }, { target, emptyFile }) {
  const volumes = [
    ...files.map((f) => ({
      type: "bind",
      source: emptyFile,
      target: path.posix.join(target, f),
      read_only: true,
      bind: { create_host_path: false },
    })),
    // Root-owned, mode 0700 (448) and read-only: no run user can list it, and none can use it to pass
    // files to another space.
    ...dirs.map((d) => ({
      type: "tmpfs",
      target: path.posix.join(target, d),
      read_only: true,
      tmpfs: { size: 4096, mode: 0o700 },
    })),
  ];
  return `${JSON.stringify({ services: { workspace: { volumes } } }, null, 2)}\n`;
}

/**
 * The check, run as a pool uid against the mounted checkout: returns one line per problem, empty
 * when nothing secret is readable. A secret-named file passes when it cannot be opened or reads
 * empty (the mask); a state folder passes when it cannot be listed or is empty.
 */
export function checkSecrets(root) {
  const problems = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(root, p);
      const dir = e.isDirectory();
      if (isStateName(e.name) || isSecretName(e.name)) {
        if (dir) {
          let listed = [];
          try {
            listed = readdirSync(full);
          } catch {
            /* refused: hidden */
          }
          if (listed.length) problems.push(`${p}/ can be listed (${listed.length} entries)`);
        } else {
          let size = 0;
          try {
            size = readFileSync(full).length;
          } catch {
            /* refused: hidden */
          }
          if (size) problems.push(`${p} can be read (${size} bytes)`);
        }
        continue;
      }
      if (dir && !SKIP_DIRS.has(e.name)) walk(p);
    }
  };
  walk("");
  return problems;
}
