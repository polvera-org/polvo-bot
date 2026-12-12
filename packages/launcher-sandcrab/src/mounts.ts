// The mounts of a sandbox: a spec's folders plus the program folders, each at the same absolute
// path. Checked here against what Sandcrab refuses (a folder outside the mount roots, mounts that
// nest, a symlink in a path, more than the cap), so the refusal names the folder and comes before
// any sandbox is made. Design: docs/plans/sandcrab-adoption.design.md, section 6 and Q4, Q5.
import { realpathSync } from "node:fs";
import { isAbsolute, normalize } from "node:path";

import {
  LauncherError,
  type LaunchFolder,
  type LaunchFolderRole,
} from "@polvo/kernel/harness";

/** A folder the Sandcrab server may mount, and everything inside it, at most at `mode`. */
export interface MountRoot {
  path: string;
  mode: "ro" | "rw";
}

/** A mount as the SDK takes it. */
export interface Mount {
  path: string;
  mode: "ro" | "rw";
}

/**
 * A run has 8 mounts of its own and 2 more per extra folder (its checkout and its mirror), so
 * four keep it within Docker's 16. A fifth is refused, not dropped.
 */
export const MAX_EXTRA_FOLDERS = 4;

const invalid = (message: string) => new LauncherError("invalid_spec", message);

/** `path` is `dir` or inside it. */
const within = (dir: string, path: string) =>
  path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);

const ROLES: Record<LaunchFolderRole, string> = {
  workdir: "the working folder",
  extra: "the extra folder",
  mirror: "the git mirror",
  memory: "the agent's memory folder",
  shared: "the space's shared folder",
  home: "the harness home",
  run: "the run folder",
  state: "the harness state folder",
  authority: "the host authority folder",
};

type Named = LaunchFolder & { program?: true };

const named = (f: Named) =>
  f.program ? `the program folder ${f.path}` : `${f.role ? ROLES[f.role] : "folder"} ${f.path}`;

/** Absolute, with no `.`, `..`, double or trailing slash. */
const plainPath = (p: string) =>
  isAbsolute(p) && normalize(p) === p && (p === "/" || !p.endsWith("/"));

/** The root `path` falls under: the longest one that holds it, as the server picks it. */
export function rootOf(path: string, roots: readonly MountRoot[]): MountRoot | null {
  let best: MountRoot | null = null;
  for (const r of roots)
    if (within(r.path, path) && (!best || r.path.length > best.path.length)) best = r;
  return best;
}

const rootList = (roots: readonly MountRoot[]) => roots.map((r) => r.path).join(", ") || "none";

export interface MountShape {
  /** Read-only mounts of every sandbox (the harness CLIs root); dropped inside a declared folder. */
  programDirs: readonly string[];
  /** What the server's config allows. A folder outside every root is refused. */
  mountRoots: readonly MountRoot[];
  maxMounts: number;
}

/**
 * The spec's folders plus the program folders, read-only. Throws `invalid_spec`, naming the
 * folder, for: more than four extra folders, a path that is not absolute and normal, two mounts
 * that are equal or nest, a folder outside every mount root or above its root's mode, a declared
 * folder that is its mount root (every space's folders of that kind in one run), more mounts than
 * the cap. A program folder may be its root: the harness root is mounted whole, read-only. Pure:
 * `checkRealPaths` looks at the disk.
 */
export function mountsOf(folders: readonly LaunchFolder[] | undefined, shape: MountShape): Mount[] {
  const declared: Named[] = [...(folders ?? [])];
  const extras = declared.filter((f) => f.role === "extra").length;
  if (extras > MAX_EXTRA_FOLDERS)
    throw invalid(
      `a run in a Sandcrab sandbox has at most ${MAX_EXTRA_FOLDERS} extra folders; this one has ${extras}`,
    );
  const program: Named[] = shape.programDirs
    .filter((p) => !declared.some((f) => within(f.path, p)))
    .map((path) => ({ path, mode: "ro", program: true }));
  const all = [...declared, ...program];
  for (const f of all) {
    if (!plainPath(f.path)) throw invalid(`${named(f)} is not a plain absolute path`);
    const other = all.find((g) => g !== f && within(g.path, f.path));
    if (other)
      throw invalid(
        other.path === f.path
          ? `${named(f)} is mounted twice`
          : `${named(f)} is inside ${named(other)}; Sandcrab does not nest mounts in one sandbox`,
      );
    const root = rootOf(f.path, shape.mountRoots);
    if (!root)
      throw invalid(
        `${named(f)} is outside the Sandcrab server's mount roots (${rootList(shape.mountRoots)})`,
      );
    if (!f.program && f.path === root.path)
      throw invalid(`${named(f)} is a whole mount root; a run gets a folder inside it`);
    if (f.mode === "rw" && root.mode === "ro")
      throw invalid(`${named(f)} is read-write, and its mount root ${root.path} is read-only`);
  }
  if (all.length > shape.maxMounts)
    throw invalid(
      `${all.length} mounts (with the program folders) is over the sandbox's cap of ${shape.maxMounts}`,
    );
  return all.map((f) => ({ path: f.path, mode: f.mode }));
}

/**
 * Throws `invalid_spec` for a mount whose path has a symlink in it or does not exist. The SDK would
 * mount the resolved path, which the spec's cwd and env do not name; the server refuses a symlink.
 */
export function checkRealPaths(mounts: readonly Mount[]): void {
  for (const m of mounts) {
    let real: string;
    try {
      real = realpathSync(m.path);
    } catch {
      throw invalid(`mount ${m.path} does not exist`);
    }
    if (real !== m.path)
      throw invalid(`mount ${m.path} has a symlink in its path (it resolves to ${real})`);
  }
}
