// The page toolchain of a Sandcrab run (issue #84). A run's sandbox is a container of the image's
// `base` stage: it has node, but not the app tree where `@polvo/site-kit` lives, and it mounts
// only folders below the server's mount roots. The harness root is one of them, mounted whole and
// read-only into every sandbox at the same path. So at start, with POLVO_ISOLATION=sandcrab, the
// image's self-contained copy of the kit (`pnpm deploy` output, made by deploy/workspace/Dockerfile)
// is copied there, once per build, with a `polvo-site` wrapper beside it:
//
//   <harness root>/polvo-site/<build id>/bin/polvo-site   the wrapper, first on a run's PATH
//   <harness root>/polvo-site/<build id>/kit/             the kit with its node_modules
//
// Written in a temporary folder beside it and renamed into place, so a build folder is whole or
// absent. Folders 0755 and files 0644 or 0755, set explicitly (the API runs with umask 0007): a
// run user is outside polvo's group, reads and runs, and cannot change a byte. Program files with
// no secret. Only the current build is kept: an older one served runs of an earlier process,
// whose sandboxes are destroyed at start. One that cannot be removed is left and logged; it
// never costs the current build its place on a run's PATH.
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, readFile, readdir, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import { errorMessage } from "@polvo/base";
import { exists, isErrno } from "@polvo/base/node";
import type { Logger } from "pino";

/** Where the image keeps the export (deploy/workspace/Dockerfile, `prod` stage): `build-id` and `kit/`. */
export const SITE_KIT_IMAGE_DIR = "/opt/polvo/site-kit";

export interface SiteKitExport {
  /** `<harness root>/polvo-site/<build id>`. */
  dir: string;
  /** The wrapper's folder: what a run's PATH starts with. */
  bin: string;
  buildId: string;
  /** False when this build was there already. */
  copied: boolean;
  /** Other entries of `polvo-site/` that could not be removed, and why: left in place, not fatal. */
  leftovers: { name: string; reason: string }[];
}

const removeEntry = (p: string) => rm(p, { recursive: true, force: true });

const BUILD_ID = /^[0-9a-f]{8,64}$/;

/** `p` is `root` or inside it. */
const inside = (root: string, p: string) => p === root || p.startsWith(`${root}${path.sep}`);

/** How many files `copyTree` copies at once: the kit is many small files. */
const COPY_POOL = 16;

/**
 * Copies the tree at `src` to `dest`, which must not exist: folders made, symbolic links made
 * again with the same target (never followed), regular files copied by content with their
 * permission bits. Anything else (a socket, a fifo, a device) is refused. Leaves cleanup of a
 * failed copy to the caller, after every copy in flight has stopped.
 *
 * Not `cp` or `copyFile`: measured in the workspace container, where the API runs as polvo with
 * ambient capabilities, `copyFile` of the root-owned kit fails with EPERM; reading and writing works.
 */
async function copyTree(src: string, dest: string): Promise<void> {
  const files: { from: string; to: string; mode: number }[] = [];
  const walk = async (from: string, to: string): Promise<void> => {
    const st = await lstat(from);
    if (st.isSymbolicLink()) await symlink(await readlink(from), to);
    else if (st.isDirectory()) {
      await mkdir(to, { mode: 0o755 });
      for (const name of await readdir(from)) await walk(path.join(from, name), path.join(to, name));
    } else if (st.isFile()) files.push({ from, to, mode: st.mode & 0o777 });
    else throw new Error(`${from} is not a folder, a file or a symbolic link; the kit cannot be copied`);
  };
  await walk(src, dest);

  // Every worker stops at the first failure and is awaited, so none writes after the caller's cleanup.
  let next = 0;
  const failures: unknown[] = [];
  const worker = async (): Promise<void> => {
    while (failures.length === 0 && next < files.length) {
      const f = files[next++]!;
      try {
        await pipeline(createReadStream(f.from), createWriteStream(f.to, { flags: "wx", mode: f.mode }));
        // The mode given to open is cut by the umask; `openUp` reads the owner's run bit.
        await chmod(f.to, f.mode);
      } catch (err) {
        failures.push(err);
      }
    }
  };
  await Promise.all(Array.from({ length: COPY_POOL }, worker));
  if (failures.length > 0) throw failures[0];
}

/**
 * Makes `dir` readable and runnable by everyone and writable by its owner only (folders 0755,
 * files 0755 when their owner may run them, else 0644), and throws for a symbolic link whose
 * target is absolute or leaves `kit`: in a sandbox only the harness root exists, so a link into
 * the app tree would dangle there.
 */
async function openUp(dir: string, kit: string): Promise<void> {
  await chmod(dir, 0o755);
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) {
      const target = await readlink(p);
      if (path.isAbsolute(target) || !inside(kit, path.resolve(dir, target)))
        throw new Error(`${path.relative(kit, p)} links to ${target}, outside the exported kit; a sandbox would not find it`);
    } else if (e.isDirectory()) await openUp(p, kit);
    else if (e.isFile()) await chmod(p, (await lstat(p)).mode & 0o100 ? 0o755 : 0o644);
  }
}

const wrapperText = (node: string, dir: string) =>
  `#!/bin/sh\nexec "${node}" "${path.join(dir, "kit", "bin", "polvo-site.mjs")}" "$@"\n`;

/** Writes `bin/polvo-site` unless it already says `text`; a new one replaces the old in one rename. */
async function writeWrapper(bin: string, text: string): Promise<void> {
  const file = path.join(bin, "polvo-site");
  // ignore: a wrapper that cannot be read is written again
  if ((await readFile(file, "utf8").catch(() => null)) === text) return;
  await mkdir(bin, { recursive: true, mode: 0o755 });
  await chmod(bin, 0o755);
  const tmp = path.join(bin, `.polvo-site-${randomBytes(4).toString("hex")}`);
  await writeFile(tmp, text, { mode: 0o755 });
  await chmod(tmp, 0o755);
  await rename(tmp, file);
}

/**
 * Puts the image's kit (`source`: `build-id` and `kit/`) under `<harnessRoot>/polvo-site/<build
 * id>/`, unless that build is there already, and removes every other entry of `polvo-site/`.
 * `node`: the node the wrapper runs, default this process's: the sandbox image is the `base`
 * stage this one is built on, so it is at the same path there. Throws a sentence that names what
 * is missing or wrong; nothing half-made is left behind. An older entry that cannot be removed
 * does not fail the export: the current build is whole by then, so it is left and returned in
 * `leftovers`. `remove` replaces the removal of an older entry (tests: one that fails).
 */
export async function exportSiteKit(o: {
  source?: string;
  harnessRoot: string;
  node?: string;
  remove?: (p: string) => Promise<void>;
}): Promise<SiteKitExport> {
  const source = o.source ?? SITE_KIT_IMAGE_DIR;
  const node = o.node ?? process.execPath;
  const remove = o.remove ?? removeEntry;
  const idFile = path.join(source, "build-id");
  let buildId: string;
  try {
    buildId = (await readFile(idFile, "utf8")).trim();
  } catch (err) {
    if (isErrno(err, "ENOENT"))
      throw new Error(
        `${idFile} is missing: this image has no page toolchain to export (an image built before it, or the development image)`,
      );
    throw err;
  }
  if (!BUILD_ID.test(buildId)) throw new Error(`${idFile} holds "${buildId}", not a build id`);
  const kit = path.join(source, "kit");
  if (!(await exists(path.join(kit, "bin", "polvo-site.mjs"))))
    throw new Error(`${path.join(kit, "bin", "polvo-site.mjs")} is missing: the image's page toolchain is incomplete`);

  const parent = path.join(o.harnessRoot, "polvo-site");
  await mkdir(parent, { recursive: true, mode: 0o755 });
  await chmod(parent, 0o755);
  const dir = path.join(parent, buildId);
  let copied = false;
  if (!(await exists(dir))) {
    const tmp = path.join(parent, `.tmp-${buildId}-${randomBytes(4).toString("hex")}`);
    try {
      await mkdir(tmp, { mode: 0o755 });
      await copyTree(kit, path.join(tmp, "kit"));
      // The wrapper names the folder's final path.
      await writeWrapper(path.join(tmp, "bin"), wrapperText(node, dir));
      await openUp(tmp, path.join(tmp, "kit"));
      await rename(tmp, dir);
      copied = true;
    } catch (err) {
      await rm(tmp, { recursive: true, force: true });
      // Another start put the same build there first: use it.
      if (!(isErrno(err, "EEXIST", "ENOTEMPTY") && (await exists(dir)))) throw err;
    }
  }
  await writeWrapper(path.join(dir, "bin"), wrapperText(node, dir));
  const leftovers: SiteKitExport["leftovers"] = [];
  for (const e of await readdir(parent)) {
    if (e === buildId) continue;
    try {
      await remove(path.join(parent, e));
    } catch (err) {
      leftovers.push({ name: e, reason: errorMessage(err) });
    }
  }
  return { dir, bin: path.join(dir, "bin"), buildId, copied, leftovers };
}

/**
 * `exportSiteKit` at a start under POLVO_ISOLATION=sandcrab: the wrapper's folder for the build
 * path, or why there is none (`checkPolvoSite` in src/sandcrab.ts reports it). Older builds it
 * could not remove are a warning, not a problem. Never rejects.
 */
export async function siteKitForSandcrab(o: {
  source?: string;
  harnessRoot: string;
  remove?: (p: string) => Promise<void>;
  log: Pick<Logger, "info" | "warn">;
}): Promise<{ siteKitBin: string | null; problem: string | null }> {
  try {
    const kit = await exportSiteKit(o);
    o.log.info({ dir: kit.dir, copied: kit.copied }, "sandcrab: the page toolchain is in the harness root");
    if (kit.leftovers.length > 0)
      o.log.warn(
        { parent: path.dirname(kit.dir), leftovers: kit.leftovers },
        "sandcrab: older page toolchain entries could not be removed from the harness root; they are left in place",
      );
    return { siteKitBin: kit.bin, problem: null };
  } catch (err) {
    return { siteKitBin: null, problem: `the page toolchain could not be put in the harness root: ${errorMessage(err)}` };
  }
}
