// What of the checkout the development stack shows the container (scripts/dev-stack.mjs): an
// allowlist, generated from the workspace at every start.
//
// From macOS a bind mount keeps no owners (spike S1, item 5): every uid in the container reads every
// file of a mounted folder, a run user (pool uid) included. A list of secret names to hide failed
// (dev-harness review M1: a save by rename drops a file mask, and hardlinks, files made later and
// names the list missed stay readable). So nothing of the checkout is mounted unless the API needs
// it to run, and what is mounted is chosen by shape, never by name:
//
//   - A generated tree, written outside the checkout and mounted read-only at /opt/polvo/current:
//     for each workspace package the API runs (`@polvo/api` and its workspace `dependencies`,
//     followed), its `package.json`, the git-tracked files its `files` and `bin` fields name
//     (migrations, bundled content, the site kit's template), and its `node_modules` rebuilt as
//     symbolic links only: one per dependency, with the same relative target as on the host, into
//     `node_modules/.pnpm` or a package of the tree. Never the host's `node_modules` folders
//     themselves: they hold tool caches (`.vite`, `.vite-temp`, `.cache`). Plus the two files of
//     the wall check and the manifest it checks against. A snapshot: a new dependency or migration
//     needs a restart (`dev-stack restart` after `pnpm install`), as it does anyway.
//   - Live, read-only binds on top of it: each package's `dist` (so `node --watch` restarts the API
//     on a rebuild; folder binds survive files replaced by rename inside them), the web app's
//     `dist` (POLVO_WEB_DIST) when it is built, and the root `node_modules/.pnpm` (every installed
//     dependency, from the lockfile; no cache folder lives in it).
//
// A file made anywhere else in the checkout, at any time, under any name, is not in the container.
// `checkShape` runs inside it as a pool uid (dev-stack-check.mjs) and fails on anything the mounted
// tree holds beyond this allowlist.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** The package the container runs; the closure of its workspace dependencies is mounted. */
export const ENTRY = "@polvo/api";
/** Built output mounted live, besides each package's own `dist`: POLVO_WEB_DIST (optional). */
export const EXTRA_DISTS = ["apps/web/dist"];
/** The wall check's own files, copied into the tree (relative to the checkout). */
export const CHECK_FILES = ["scripts/dev-stack-check.mjs", "scripts/dev-stack-mounts.mjs"];
/** Where the tree keeps its manifest. */
export const MANIFEST = "scripts/dev-stack-allowlist.json";
/** Every dependency pnpm installed, by its store layout. */
export const PNPM_STORE = "node_modules/.pnpm";

class MountError extends Error {}
const failClosed = (s) => {
  throw new MountError(s);
};

/** The folders of pnpm-workspace.yaml's `packages` (only `dir/*` and plain `dir` entries). */
export function workspaceDirs(root) {
  const text = readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8");
  const globs = [];
  let inPackages = false;
  for (const line of text.split("\n")) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    const m = /^\s+-\s+["']?([^"'#\s]+)["']?\s*$/.exec(line);
    if (m) globs.push(m[1]);
    else if (/^\S/.test(line)) break;
  }
  if (!globs.length) failClosed("pnpm-workspace.yaml lists no packages");
  const dirs = [];
  for (const g of globs) {
    if (!/^[\w.-]+(\/[\w.-]+)*(\/\*)?$/.test(g) || g.split("/").includes(".."))
      failClosed(`pnpm-workspace.yaml: "${g}" is not a pattern this script reads (dir or dir/*)`);
    if (!g.endsWith("/*")) {
      dirs.push(g);
      continue;
    }
    const parent = g.slice(0, -2);
    for (const e of readdirSync(path.join(root, parent), { withFileTypes: true }))
      if (e.isDirectory() && existsSync(path.join(root, parent, e.name, "package.json")))
        dirs.push(`${parent}/${e.name}`);
  }
  return dirs;
}

/** The workspace packages `entry` runs on: itself and its `workspace:` dependencies, followed. */
export function closure(root, entry = ENTRY) {
  const byName = new Map();
  for (const dir of workspaceDirs(root)) {
    const pkg = JSON.parse(readFileSync(path.join(root, dir, "package.json"), "utf8"));
    if (pkg.name) byName.set(pkg.name, { dir, pkg });
  }
  const out = new Map();
  const visit = (name) => {
    if (out.has(name)) return;
    const p = byName.get(name);
    if (!p) failClosed(`${name} is not a package of this workspace`);
    out.set(name, p);
    for (const [dep, spec] of Object.entries(p.pkg.dependencies ?? {}))
      if (String(spec).startsWith("workspace:")) visit(dep);
  };
  visit(entry);
  return [...out.values()].sort((a, b) => a.dir.localeCompare(b.dir));
}

/** The paths a package's `files` and `bin` fields name, relative to it, except `dist`. */
function shippedPaths(pkg) {
  const bins = typeof pkg.bin === "string" ? [pkg.bin] : Object.values(pkg.bin ?? {});
  const out = new Set();
  for (const p of [...(pkg.files ?? []), ...bins]) {
    const rel = path.posix.normalize(String(p).replace(/^\.\//, "")).replace(/\/$/, "");
    if (rel === "dist" || rel.startsWith("dist/")) continue;
    if (!rel || rel.startsWith("..") || path.posix.isAbsolute(rel) || /[*?[]/.test(rel))
      failClosed(`${pkg.name}: "${p}" in files/bin is not a plain path inside the package`);
    out.add(rel);
  }
  return [...out];
}

/** git-tracked files under `rels` (relative to the checkout). Untracked files are never copied. */
function tracked(root, rels) {
  if (!rels.length) return [];
  const out = execFileSync("git", ["ls-files", "-z", "--", ...rels], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split("\0").filter(Boolean);
}

/**
 * A package's dependency links: every symbolic link directly in `<dir>/node_modules` (or one level
 * down in a `@scope` folder) whose relative target lands in node_modules/.pnpm or in a package of
 * the tree. Anything else there (`.bin`, `.vite`, `.cache`, a real folder, an absolute link) is
 * left out.
 */
function dependencyLinks(root, dir, packageDirs) {
  const links = [];
  const nm = path.posix.join(dir, "node_modules");
  const inside = (rel) => {
    const target = readlinkSync(path.join(root, rel));
    if (path.isAbsolute(target)) return null;
    const to = path.posix.normalize(path.posix.join(path.posix.dirname(rel), target));
    if (to.startsWith(`${PNPM_STORE}/`) || packageDirs.has(to)) return target;
    return null;
  };
  const scan = (rel, depth) => {
    let entries;
    try {
      entries = readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const p = `${rel}/${e.name}`;
      if (e.isSymbolicLink()) {
        const target = inside(p);
        if (target) links.push({ path: p, target });
      } else if (e.isDirectory() && depth === 0 && e.name.startsWith("@")) scan(p, 1);
    }
  };
  scan(nm, 0);
  return links;
}

/**
 * The allowlist for this checkout: `files` (copied into the tree: `{path, from}`), `links`
 * (`{path, target}`), `dirs` (made empty in the tree), `binds` (checkout folders mounted live at
 * the same path). Throws when something the API needs is missing (fail closed).
 */
export function plan(root) {
  const pkgs = closure(root);
  const packageDirs = new Set(pkgs.map((p) => p.dir));
  const files = [];
  const links = [];
  const binds = [];
  for (const { dir, pkg } of pkgs) {
    files.push({ path: `${dir}/package.json`, from: `${dir}/package.json` });
    const dist = `${dir}/dist`;
    if (!existsSync(path.join(root, dist)) || !readdirSync(path.join(root, dist)).length)
      failClosed(`${dist} is missing or empty: run \`pnpm install && pnpm build\` first.`);
    binds.push(dist);
    const shipped = shippedPaths(pkg).map((p) => `${dir}/${p}`);
    for (const p of shipped)
      if (!existsSync(path.join(root, p)))
        failClosed(`${p} (files/bin of ${pkg.name}) is missing from the checkout`);
    const listed = tracked(root, shipped);
    for (const p of shipped)
      if (!listed.some((f) => f === p || f.startsWith(`${p}/`)))
        failClosed(`${p} (files/bin of ${pkg.name}) holds no file tracked by git`);
    for (const f of listed) files.push({ path: f, from: f });
    if (!existsSync(path.join(root, dir, "node_modules")))
      failClosed(`${dir}/node_modules is missing: run \`pnpm install\` first.`);
    links.push(...dependencyLinks(root, dir, packageDirs));
  }
  if (!existsSync(path.join(root, PNPM_STORE)))
    failClosed(`${PNPM_STORE} is missing: run \`pnpm install\` first.`);
  binds.push(PNPM_STORE);
  for (const d of EXTRA_DISTS) if (existsSync(path.join(root, d, "index.html"))) binds.push(d);
  for (const f of CHECK_FILES) {
    if (!existsSync(path.join(root, f))) failClosed(`${f} is missing`);
    files.push({ path: f, from: f });
  }
  const dirs = new Set();
  const addParents = (p) => {
    for (let d = path.posix.dirname(p); d !== "."; d = path.posix.dirname(d)) dirs.add(d);
  };
  for (const e of [...files, ...links, { path: MANIFEST }]) addParents(e.path);
  for (const b of binds) {
    dirs.add(b);
    addParents(b);
  }
  return {
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    links: links.sort((a, b) => a.path.localeCompare(b.path)),
    dirs: [...dirs].sort(),
    binds: binds.sort(),
  };
}

/** What the tree holds, as the check sees it: path to `dir`, `file` or `link:<target>`. */
export function manifestOf(p) {
  const entries = {};
  for (const d of p.dirs) entries[d] = "dir";
  for (const f of p.files) entries[f.path] = "file";
  for (const l of p.links) entries[l.path] = `link:${l.target}`;
  entries[MANIFEST] = "file";
  return { binds: p.binds, entries };
}

/**
 * Writes the tree for `p` under `parent` and returns its folder: `tree-<hash>`, named by its
 * content, so an unchanged checkout reuses the folder a running container still has mounted, and a
 * changed one gets a new path (compose then recreates the container).
 */
export function writeTree(root, p, parent) {
  // A tracked symbolic link would be followed by the copy and its target written into the tree
  // (review N6): refused, whatever it points at.
  for (const f of p.files)
    if (!lstatSync(path.join(root, f.from)).isFile())
      failClosed(`${f.from} is not a plain file (a link is never copied into the container)`);
  const manifest = `${JSON.stringify(manifestOf(p), null, 2)}\n`;
  const h = createHash("sha256").update(manifest);
  for (const f of p.files) h.update(`\0${f.path}\0`).update(readFileSync(path.join(root, f.from)));
  const final = path.join(parent, `tree-${h.digest("hex").slice(0, 16)}`);
  if (existsSync(final)) return final;
  const tmp = path.join(parent, `.tree-${process.pid}-${Date.now()}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { mode: 0o755 });
  for (const d of p.dirs) mkdirSync(path.join(tmp, d), { recursive: true, mode: 0o755 });
  for (const f of p.files) copyFileSync(path.join(root, f.from), path.join(tmp, f.path));
  for (const l of p.links) symlinkSync(l.target, path.join(tmp, l.path));
  writeFileSync(path.join(tmp, MANIFEST), manifest, { mode: 0o644 });
  renameSync(tmp, final);
  return final;
}

/** Trees of earlier starts, except `keep`. */
export function staleTrees(parent, keep) {
  return readdirSync(parent)
    .filter((n) => /^\.?tree-/.test(n) && path.join(parent, n) !== keep)
    .map((n) => path.join(parent, n));
}

/** The compose override: the tree at `target`, then each live bind at the same path below it. */
export function mountOverride(root, p, tree, target) {
  const bind = (source, at) => ({
    type: "bind",
    source,
    target: at,
    read_only: true,
    bind: { create_host_path: false },
  });
  const volumes = [
    bind(tree, target),
    ...p.binds.map((b) => bind(path.join(root, b), path.posix.join(target, b))),
  ];
  return `${JSON.stringify({ services: { workspace: { volumes } } }, null, 2)}\n`;
}

/**
 * The container's binds against the override (review N3): `actual` is `docker inspect`'s `Mounts`
 * of the running workspace container, `override` the text `mountOverride` wrote. Every bind must
 * be one of the override's, at its target and read-only, and every one of the override's must be
 * there. A bind from anywhere else (a compose file edited by hand, an extra `-v`) is a problem
 * whatever its source: the checkout's walls are only the allowlist. Volumes and tmpfs are not
 * binds. One line per problem, empty when they match.
 */
export function checkBinds(actual, override) {
  const want = new Map(
    JSON.parse(override).services.workspace.volumes.map((v) => [v.target, path.resolve(v.source)]),
  );
  const problems = [];
  const seen = new Set();
  for (const m of actual) {
    if (m.Type !== "bind") continue;
    const source = path.resolve(String(m.Source));
    const at = String(m.Destination);
    if (want.get(at) !== source) {
      problems.push(`${at}: a bind of ${source} that is not in the allowlist`);
      continue;
    }
    seen.add(at);
    if (m.RW !== false) problems.push(`${at}: bound writable, the allowlist says read-only`);
  }
  for (const at of want.keys())
    if (!seen.has(at)) problems.push(`${at}: in the allowlist but not bound in the container`);
  return problems;
}

/**
 * What a build writes into a `dist` (tsc, Vite, the ui kit's copied docs and fonts): never a
 * dotfile, and one of these endings. A secret saved there by hand (`x.env`, `.npmrc`, `key.pem`)
 * fails the check; one named like build output (`secret.json`) does not (docs/dev.md).
 */
export const BUILD_FILE =
  /^[^.].*\.(?:m?js|cjs|map|d\.[mc]?ts|css|html|json|md|txt|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|webmanifest)$/;

/**
 * The check, run as a pool uid against the mounted tree: one line per problem, empty when the tree
 * holds exactly the allowlist. Bound folders are checked by shape: `dist` holds plain folders and
 * single-link files with a build output's name (BUILD_FILE; a hardlink into it is refused).
 * node_modules/.pnpm holds pnpm's own entries, two levels deep: `<name>@<version>/` holds only
 * `node_modules`, and no `node_modules` there holds a dot-entry but `.bin`. The packages' own files
 * below that are not read: the store holds tens of thousands, and the check runs at every start.
 * `absent`: checkout paths that must not exist in the container (the planted probes).
 */
export function checkShape(root, absent = []) {
  const problems = [];
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path.join(root, MANIFEST), "utf8"));
  } catch (err) {
    return [`${MANIFEST} cannot be read: ${err.code ?? err.message}`];
  }
  const binds = new Set(manifest.binds);
  const seen = new Set();
  const kindOf = (st, full) =>
    st.isSymbolicLink()
      ? `link:${readlinkSync(full)}`
      : st.isDirectory()
        ? "dir"
        : st.isFile()
          ? "file"
          : "other";
  const walkDist = (rel) => {
    for (const e of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`;
      const st = lstatSync(path.join(root, p));
      if (e.name.startsWith(".")) problems.push(`${p}: a dot-entry in a build output`);
      else if (st.isDirectory()) walkDist(p);
      else if (!st.isFile()) problems.push(`${p}: not a plain file in a build output`);
      else if (!BUILD_FILE.test(e.name))
        problems.push(`${p}: not a name a build writes (BUILD_FILE)`);
      else if (st.nlink > 1)
        problems.push(`${p}: a hardlink (${st.nlink} links) in a build output`);
    }
  };
  const ls = (rel) => readdirSync(path.join(root, rel), { withFileTypes: true });
  /** A store `node_modules`: package and scope folders and links, `.bin`, nothing else dotted. */
  const storeModules = (rel) => {
    for (const e of ls(rel))
      if (e.name.startsWith(".") && !(e.name === ".bin" && e.isDirectory()))
        problems.push(`${rel}/${e.name}: a dot-entry in pnpm's store`);
  };
  const checkStore = (rel) => {
    for (const e of ls(rel)) {
      const p = `${rel}/${e.name}`;
      if (e.name === "lock.yaml" && e.isFile()) continue;
      if (e.name === "node_modules" && e.isDirectory()) {
        storeModules(p);
        continue;
      }
      if (e.name.startsWith(".") || !e.name.includes("@") || !e.isDirectory()) {
        problems.push(`${p}: not an entry of pnpm's store layout`);
        continue;
      }
      for (const inner of ls(p))
        if (inner.name === "node_modules" && inner.isDirectory()) storeModules(`${p}/node_modules`);
        else problems.push(`${p}/${inner.name}: not an entry of pnpm's store layout`);
    }
  };
  const walk = (rel) => {
    for (const name of readdirSync(path.join(root, rel))) {
      const p = rel ? `${rel}/${name}` : name;
      const full = path.join(root, p);
      const want = manifest.entries[p];
      seen.add(p);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue; // gone meanwhile
      }
      const kind = kindOf(st, full);
      if (!want) {
        problems.push(`${p}: in the container but not in the allowlist (${kind})`);
        continue;
      }
      if (kind !== want) {
        problems.push(`${p}: is ${kind}, the allowlist says ${want}`);
        continue;
      }
      if (st.isFile() && st.nlink > 1) problems.push(`${p}: a hardlink (${st.nlink} links)`);
      if (binds.has(p)) {
        if (p === PNPM_STORE) checkStore(p);
        else walkDist(p);
      } else if (kind === "dir") walk(p);
    }
  };
  walk("");
  for (const p of Object.keys(manifest.entries))
    if (!seen.has(p)) problems.push(`${p}: in the allowlist but missing in the container`);
  for (const p of absent) {
    let there = true;
    try {
      lstatSync(path.join(root, p));
    } catch {
      there = false;
    }
    if (there) problems.push(`${p}: a probe planted in the checkout is visible in the container`);
  }
  return problems;
}

/** Bytes a probe file holds; a match in the container means the probe got through. */
export const PROBE_BODY = "POLVO_DEV_STACK_PROBE=not-a-secret\n";

/**
 * Plants the four bypasses of the review (a file made after the start, one saved by rename, one in
 * a package's `src`, a hardlink of the first) in the checkout, and returns their paths and an
 * undo. The container must show none of them.
 */
export function plantProbes(root, tag) {
  const late = `.dev-stack-probe-${tag}.env`;
  const renamed = `.dev-stack-probe-${tag}-renamed.env`;
  const inSrc = `apps/api/src/.dev-stack-probe-${tag}.env`;
  const linked = `apps/api/src/.dev-stack-probe-${tag}-hardlink.txt`;
  const made = [];
  const put = (rel, body) => {
    writeFileSync(path.join(root, rel), body, { mode: 0o600 });
    made.push(rel);
  };
  put(late, PROBE_BODY);
  put(renamed, "old\n");
  const tmp = `${renamed}.tmp`;
  writeFileSync(path.join(root, tmp), PROBE_BODY, { mode: 0o600 });
  renameSync(path.join(root, tmp), path.join(root, renamed));
  put(inSrc, PROBE_BODY);
  linkSync(path.join(root, late), path.join(root, linked));
  made.push(linked);
  if (statSync(path.join(root, late)).nlink < 2) failClosed("the hardlink probe was not made");
  return {
    paths: [late, renamed, inSrc, linked],
    undo: () => {
      for (const p of made) rmSync(path.join(root, p), { force: true });
    },
  };
}

export { MountError };
