// node --test scripts/dev-stack-mounts.test.mjs
// The allowlist the development stack mounts instead of the checkout (dev-stack-mounts.mjs): what
// the plan takes, what it leaves out whatever the name, that it fails closed, and the shape check
// a pool uid runs inside the container (here against the generated tree with the binds copied in).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  CHECK_FILES,
  checkBinds,
  checkShape,
  closure,
  mountOverride,
  plan,
  plantProbes,
  staleTrees,
  writeTree,
} from "./dev-stack-mounts.mjs";

const tmp = mkdtempSync(path.join(tmpdir(), "dev-stack-mounts-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const here = path.dirname(new URL(import.meta.url).pathname);

/** A small workspace: api -> db (ships drizzle/), a dev-only package, secrets and caches around. */
function checkout(name) {
  const root = path.join(tmp, name);
  const put = (rel, body = "x") => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  const link = (rel, target) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    symlinkSync(target, path.join(root, rel));
  };
  put(
    "pnpm-workspace.yaml",
    "packages:\n  - apps/*\n  - packages/*\n\nonlyBuiltDependencies:\n  - esbuild\n",
  );
  put("package.json", '{"name":"root"}');
  put(
    "apps/api/package.json",
    JSON.stringify({
      name: "@polvo/api",
      bin: { polvo: "./bin/polvo.mjs" },
      dependencies: { "@polvo/db": "workspace:*", fastify: "^5" },
      devDependencies: { "@polvo/tools": "workspace:*" },
    }),
  );
  put("apps/api/bin/polvo.mjs", "// cli\n");
  put("apps/api/dist/main.js", "export {};\n");
  put("apps/api/src/main.ts", "export {};\n");
  put("apps/api/.env", "BETTER_AUTH_SECRET=abc\n");
  put("apps/api/.mcp.json", '{"token":"abc"}');
  put(
    "packages/db/package.json",
    JSON.stringify({ name: "@polvo/db", files: ["dist", "drizzle"], dependencies: {} }),
  );
  put("packages/db/dist/index.js", "export {};\n");
  put("packages/db/drizzle/0001.sql", "create table t ();\n");
  put("packages/db/drizzle/untracked-secret.sql", "-- dump with secrets\n");
  put("packages/tools/package.json", JSON.stringify({ name: "@polvo/tools" }));
  put("packages/tools/dist/index.js", "export {};\n");
  put(".env", "SECRET=1\n");
  put(".aws/credentials", "[default]\n");
  put("credentials.json", "{}");
  put(".git-probe/config", "[core]\n");
  // node_modules: the store, links into it and to packages, and caches that must stay out.
  put("node_modules/.pnpm/lock.yaml", "lockfileVersion: 9\n");
  put("node_modules/.pnpm/fastify@5.0.0/node_modules/fastify/index.js", "module.exports={}\n");
  put("node_modules/.vite-temp/vite.config.mjs", "secret config\n");
  link(
    "apps/api/node_modules/fastify",
    "../../../node_modules/.pnpm/fastify@5.0.0/node_modules/fastify",
  );
  link("apps/api/node_modules/@polvo/db", "../../../../packages/db");
  link("apps/api/node_modules/@polvo/tools", "../../../../packages/tools");
  link("apps/api/node_modules/outside", "/etc");
  link("apps/api/node_modules/escape", "../../../.aws");
  put("apps/api/node_modules/.vite/vitest/results.json", "{}");
  put("apps/api/node_modules/.bin/tsc", "#!/bin/sh\n");
  mkdirSync(path.join(root, "packages/db/node_modules"), { recursive: true });
  mkdirSync(path.join(root, "packages/tools/node_modules"), { recursive: true });
  for (const f of CHECK_FILES) cpSync(path.join(here, path.basename(f)), path.join(root, f));
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync(
    "git",
    ["add", "apps/api/bin", "packages/db/drizzle/0001.sql", "package.json", "scripts"],
    { cwd: root },
  );
  return root;
}

/** The container's view: the tree with each bind copied in at its path. */
function mounted(root, p, tree) {
  const view = path.join(tmp, `view-${path.basename(root)}`);
  rmSync(view, { recursive: true, force: true });
  cpSync(tree, view, { recursive: true, verbatimSymlinks: true });
  for (const b of p.binds)
    cpSync(path.join(root, b), path.join(view, b), { recursive: true, verbatimSymlinks: true });
  return view;
}

test("the closure follows workspace dependencies, not devDependencies", () => {
  const root = checkout("closure");
  assert.deepEqual(
    closure(root).map((p) => p.pkg.name),
    ["@polvo/api", "@polvo/db"],
  );
});

test("the plan takes package.json, dist, tracked shipped files and dependency links only", () => {
  const root = checkout("plan");
  const p = plan(root);
  const files = p.files.map((f) => f.path);
  assert.deepEqual(files, [
    "apps/api/bin/polvo.mjs",
    "apps/api/package.json",
    "packages/db/drizzle/0001.sql",
    "packages/db/package.json",
    "scripts/dev-stack-check.mjs",
    "scripts/dev-stack-mounts.mjs",
  ]);
  assert.deepEqual(p.binds, ["apps/api/dist", "node_modules/.pnpm", "packages/db/dist"]);
  assert.deepEqual(
    p.links.map((l) => l.path),
    ["apps/api/node_modules/@polvo/db", "apps/api/node_modules/fastify"],
  );
  const everything = JSON.stringify(p);
  for (const out of [
    ".env",
    ".mcp.json",
    ".aws",
    "credentials.json",
    "untracked-secret",
    ".vite",
    ".bin",
    "src/",
    "/etc",
    "packages/tools",
  ])
    assert.ok(!everything.includes(out), `${out} must not be in the plan`);
});

test("the plan fails closed when something the API needs is missing", () => {
  const noDist = checkout("no-dist");
  rmSync(path.join(noDist, "packages/db/dist"), { recursive: true });
  assert.throws(() => plan(noDist), /packages\/db\/dist is missing/);

  const noStore = checkout("no-store");
  rmSync(path.join(noStore, "node_modules/.pnpm"), { recursive: true });
  assert.throws(() => plan(noStore), /node_modules\/.pnpm is missing/);

  const noShipped = checkout("no-shipped");
  rmSync(path.join(noShipped, "packages/db/drizzle"), { recursive: true });
  assert.throws(() => plan(noShipped), /packages\/db\/drizzle .* is missing/);

  const untracked = checkout("untracked");
  execFileSync("git", ["rm", "-q", "--cached", "packages/db/drizzle/0001.sql"], { cwd: untracked });
  assert.throws(() => plan(untracked), /holds no file tracked by git/);
});

test("the tree is named by its content and reused when nothing changed", () => {
  const root = checkout("tree");
  const parent = path.join(tmp, "trees");
  mkdirSync(parent);
  const p = plan(root);
  const a = writeTree(root, p, parent);
  assert.equal(writeTree(root, p, parent), a);
  assert.equal(readlinkSync(path.join(a, "apps/api/node_modules/fastify")), p.links[1].target);
  writeFileSync(path.join(root, "packages/db/drizzle/0001.sql"), "create table u ();\n");
  const b = writeTree(root, plan(root), parent);
  assert.notEqual(b, a);
  assert.deepEqual(staleTrees(parent, b), [a]);
  const o = JSON.parse(mountOverride(root, p, a, "/opt/polvo/current"));
  const v = o.services.workspace.volumes;
  assert.equal(v[0].source, a);
  assert.equal(v[0].target, "/opt/polvo/current");
  assert.ok(v.every((m) => m.read_only === true && m.type === "bind"));
  assert.ok(v.some((m) => m.target === "/opt/polvo/current/packages/db/dist"));
});

test("the shape check passes on the allowlist and fails on anything else", () => {
  const root = checkout("shape");
  const parent = path.join(tmp, "trees-shape");
  mkdirSync(parent);
  const p = plan(root);
  const view = mounted(root, p, writeTree(root, p, parent));
  assert.deepEqual(checkShape(view), []);

  writeFileSync(path.join(view, ".env"), "SECRET=1\n");
  writeFileSync(path.join(view, "apps/api/dist/.mcp.json"), "{}");
  linkSync(path.join(view, ".env"), path.join(view, "packages/db/dist/hl.txt"));
  mkdirSync(path.join(view, "node_modules/.pnpm/.cache"));
  symlinkSync("/etc", path.join(view, "apps/api/dist/etc"));
  rmSync(path.join(view, "packages/db/package.json"));
  // Review N2: secrets saved later into a live bind, a level or two down.
  mkdirSync(path.join(view, "apps/api/dist/sub"));
  writeFileSync(path.join(view, "apps/api/dist/sub/probe.env"), "SECRET=1\n");
  writeFileSync(path.join(view, "apps/api/dist/sub/chunk.js"), "export {};\n");
  mkdirSync(path.join(view, "node_modules/.pnpm/node_modules/.nebula"), { recursive: true });
  writeFileSync(path.join(view, "node_modules/.pnpm/fastify@5.0.0/x.env"), "SECRET=1\n");
  mkdirSync(path.join(view, "node_modules/.pnpm/fastify@5.0.0/node_modules/.vite"));
  mkdirSync(path.join(view, "node_modules/.pnpm/fastify@5.0.0/node_modules/.bin"));
  const problems = checkShape(view).join("\n");
  assert.match(problems, /^\.env: in the container but not in the allowlist/m);
  assert.match(problems, /packages\/db\/dist\/hl\.txt: a hardlink/);
  assert.match(problems, /node_modules\/\.pnpm\/\.cache: not an entry of pnpm's store layout/);
  assert.match(problems, /apps\/api\/dist\/etc: not a plain file/);
  assert.match(problems, /packages\/db\/package\.json: in the allowlist but missing/);
  assert.match(problems, /apps\/api\/dist\/\.mcp\.json: a dot-entry in a build output/);
  assert.match(problems, /apps\/api\/dist\/sub\/probe\.env: not a name a build writes/);
  assert.doesNotMatch(problems, /chunk\.js/);
  assert.match(problems, /node_modules\/\.pnpm\/node_modules\/\.nebula: a dot-entry/);
  assert.match(problems, /fastify@5\.0\.0\/x\.env: not an entry of pnpm's store layout/);
  assert.match(problems, /fastify@5\.0\.0\/node_modules\/\.vite: a dot-entry/);
  assert.doesNotMatch(problems, /\.bin/);
});

test("a tracked symbolic link among the copied files fails the start (review N6)", () => {
  const root = checkout("tracked-link");
  symlinkSync("../../../.env", path.join(root, "packages/db/drizzle/0002.sql"));
  execFileSync("git", ["add", "packages/db/drizzle/0002.sql"], { cwd: root });
  const parent = path.join(tmp, "trees-tracked-link");
  mkdirSync(parent);
  assert.throws(
    () => writeTree(root, plan(root), parent),
    /packages\/db\/drizzle\/0002\.sql is not a plain file/,
  );
});

test("the container's binds must be exactly the override's, read-only (review N3)", () => {
  const root = checkout("binds");
  const parent = path.join(tmp, "trees-binds");
  mkdirSync(parent);
  const p = plan(root);
  const tree = writeTree(root, p, parent);
  const override = mountOverride(root, p, tree, "/opt/polvo/current");
  const asInspect = JSON.parse(override).services.workspace.volumes.map((v) => ({
    Type: "bind",
    Source: v.source,
    Destination: v.target,
    RW: false,
  }));
  const volumes = [
    { Type: "volume", Name: "polvo-dev_data", Destination: "/var/lib/polvo", RW: true },
    { Type: "tmpfs", Destination: "/tmp", RW: true },
  ];
  assert.deepEqual(checkBinds([...asInspect, ...volumes], override), []);

  const extra = { Type: "bind", Source: root, Destination: "/src", RW: true };
  const writable = { ...asInspect[1], RW: true };
  const problems = checkBinds(
    [asInspect[0], writable, ...asInspect.slice(2), extra, ...volumes],
    override,
  ).join("\n");
  assert.match(problems, /^\/src: a bind of .* that is not in the allowlist$/m);
  assert.match(problems, new RegExp(`^${asInspect[1].Destination}: bound writable`, "m"));
  // A bind moved to another source, or one gone, fails too.
  const moved = { ...asInspect[0], Source: path.join(root, "apps") };
  const missing = checkBinds([moved, ...asInspect.slice(2)], override).join("\n");
  assert.match(missing, /^\/opt\/polvo\/current: a bind of .*apps that is not in the allowlist$/m);
  assert.match(
    missing,
    new RegExp(`^${asInspect[1].Destination}: in the allowlist but not bound`, "m"),
  );
});

test("probes planted in the checkout (late, renamed, in src, hardlinked) never reach the view", () => {
  const root = checkout("probes");
  const parent = path.join(tmp, "trees-probes");
  mkdirSync(parent);
  const p = plan(root);
  const tree = writeTree(root, p, parent);
  const probes = plantProbes(root, "t1");
  try {
    assert.equal(probes.paths.length, 4);
    for (const rel of probes.paths) assert.ok(existsSync(path.join(root, rel)), rel);
    // Planted after the tree was written; the plan of a fresh start leaves them out too.
    const again = JSON.stringify(plan(root));
    for (const rel of probes.paths) assert.ok(!again.includes(path.basename(rel)), rel);
    assert.deepEqual(checkShape(mounted(root, p, tree), probes.paths), []);
    // The check would see one that got through.
    const leaky = mounted(root, p, tree);
    writeFileSync(path.join(leaky, probes.paths[0]), "x");
    assert.match(
      checkShape(leaky, probes.paths).join("\n"),
      /a probe planted in the checkout is visible/,
    );
  } finally {
    probes.undo();
  }
  for (const rel of probes.paths) assert.ok(!existsSync(path.join(root, rel)), rel);
});
