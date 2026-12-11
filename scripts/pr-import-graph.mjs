import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import ts from "typescript";

import { workspace } from "./cross-reads.mjs";
import { check } from "./package-edges.mjs";

const posix = path.posix;
const source = (file) => /\.[cm]?tsx?$/.test(file);
const packageJson = (file) =>
  /^(?:apps|packages|packages\/plugins)\/[^/]+\/package\.json$/.test(file);
const maxBuffer = 128 * 1024 * 1024;

export function revision(cwd, ref) {
  if (!ref) throw new Error("Both --base and --head are required");
  return execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], {
    cwd,
    encoding: "utf8",
  }).trim();
}

export function changedPaths(cwd, base, head) {
  const parts = execFileSync("git", ["diff", "--name-status", "-z", "-M", base, head, "--"], {
    cwd,
    encoding: "utf8",
    maxBuffer,
  }).split("\0");
  const changed = [];
  for (let i = 0; parts[i];) {
    const status = parts[i++][0];
    const file = parts[i++];
    const newPath = status === "R" ? parts[i++] : file;
    changed.push({
      status,
      oldPath: status === "A" ? null : file,
      newPath: status === "D" ? null : newPath,
    });
  }
  return changed;
}

export function readTree(cwd, ref, take) {
  const entries = execFileSync("git", ["ls-tree", "-rz", ref], {
    cwd,
    encoding: "utf8",
    maxBuffer,
  }).split("\0");
  const blobs = [];
  for (const entry of entries) {
    const tab = entry.indexOf("\t");
    const file = entry.slice(tab + 1);
    const [, type, oid] = entry.slice(0, tab).split(" ");
    if (type === "blob" && take(file)) blobs.push({ file, oid });
  }
  if (!blobs.length) return new Map();
  const contents = execFileSync("git", ["cat-file", "--batch"], {
    cwd,
    input: blobs.map(({ oid }) => oid + "\n").join(""),
    maxBuffer,
  });
  let offset = 0;
  return new Map(
    blobs.map(({ file }) => {
      const headerEnd = contents.indexOf(10, offset);
      const length = Number(contents.toString("ascii", offset, headerEnd).split(" ")[2]);
      if (!Number.isSafeInteger(length)) throw new Error(`Could not read ${file} at ${ref}`);
      const start = headerEnd + 1;
      offset = start + length + 1;
      return [file, contents.toString("utf8", start, start + length)];
    }),
  );
}

function packagesOf(files) {
  const root = mkdtempSync(path.join(tmpdir(), "polvo-quality-manifests-"));
  try {
    for (const [file, text] of files) {
      if (!packageJson(file)) continue;
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    return workspace(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function importsOf(text) {
  return [
    ...new Set(ts.preProcessFile(text, true, true).importedFiles.map(({ fileName }) => fileName)),
  ];
}

function relativeTarget(file, specifier, imports) {
  if (!specifier.startsWith(".")) return undefined;
  const target = posix.normalize(posix.join(posix.dirname(file), specifier));
  const stem = target.replace(/\.[cm]?jsx?$/, "");
  return [
    target,
    ...[".ts", ".tsx", ".mts", ".cts", "/index.ts", "/index.tsx"].map((suffix) => stem + suffix),
  ].find((name) => imports.has(name));
}

function graphOf(imports) {
  return new Map(
    [...imports].map(([file, specifiers]) => [
      file,
      specifiers.map((specifier) => relativeTarget(file, specifier, imports)).filter(Boolean),
    ]),
  );
}

function edgesOf(packages, imports) {
  const edges = new Map();
  const add = (edge) => {
    const key = JSON.stringify([edge.fromPkg, edge.toPkg, edge.kind]);
    if (!edges.has(key)) edges.set(key, edge);
  };
  const names = new Set(packages.map(({ name }) => name));
  const ordered = packages.slice().sort((a, b) => b.dir.length - a.dir.length);
  for (const { name, deps } of packages) {
    for (const toPkg of deps) add({ fromPkg: name, toPkg, kind: "package_json" });
  }
  for (const [file, specifiers] of imports) {
    const fromPkg = ordered.find(({ dir }) => file.startsWith(dir + "/"))?.name;
    if (!fromPkg) continue;
    for (const specifier of specifiers) {
      const toPkg = /^@polvo\/[^/]+/.exec(specifier)?.[0];
      if (names.has(toPkg) && toPkg !== fromPkg)
        add({ fromPkg, toPkg, kind: "import", sampleFile: file });
    }
  }
  return edges;
}

function cycles(graph) {
  const indices = new Map();
  const low = new Map();
  const stack = [];
  const active = new Set();
  const groups = new Map();

  function visit(file) {
    indices.set(file, indices.size);
    low.set(file, indices.get(file));
    stack.push(file);
    active.add(file);
    for (const next of graph.get(file)) {
      if (!indices.has(next)) {
        visit(next);
        low.set(file, Math.min(low.get(file), low.get(next)));
      } else if (active.has(next)) {
        low.set(file, Math.min(low.get(file), indices.get(next)));
      }
    }
    if (low.get(file) !== indices.get(file)) return;
    const group = [];
    let member;
    do {
      member = stack.pop();
      active.delete(member);
      group.push(member);
    } while (member !== file);
    group.sort();
    if (group.length > 1) groups.set(JSON.stringify(group), group);
  }
  for (const file of graph.keys()) if (!indices.has(file)) visit(file);
  return groups;
}

export function addedValues(before, after) {
  return [...after.keys()]
    .sort()
    .filter((key) => !before.has(key))
    .map((key) => after.get(key));
}

export function graphDelta(before, after, changed) {
  const beforeImports = new Map(
    [...before].filter(([file]) => source(file)).map(([file, text]) => [file, importsOf(text)]),
  );
  const afterImports = new Map(beforeImports);
  const fanOutDelta = [];
  for (const { oldPath } of changed) {
    if (oldPath) afterImports.delete(oldPath);
  }
  for (const { oldPath, newPath } of changed) {
    const oldSource = oldPath && source(oldPath);
    const newSource = newPath && source(newPath);
    if (!oldSource && !newSource) continue;
    const oldCount = oldSource ? (beforeImports.get(oldPath)?.length ?? 0) : 0;
    const imports = newSource ? importsOf(after.get(newPath) ?? "") : [];
    if (newSource) afterImports.set(newPath, imports);
    fanOutDelta.push({
      path: newPath ?? oldPath,
      before: oldCount,
      after: imports.length,
      delta: imports.length - oldCount,
    });
  }
  fanOutDelta.sort((a, b) => a.path.localeCompare(b.path));
  const headPackages = packagesOf(after);
  const beforeEdges = edgesOf(packagesOf(before), beforeImports);
  const afterEdges = edgesOf(headPackages, afterImports);
  return {
    newCrossPackageEdges: addedValues(beforeEdges, afterEdges),
    removedCrossPackageEdges: addedValues(afterEdges, beforeEdges),
    packageEdgeViolations: check(headPackages),
    fanOutDelta,
    maxFanOutDelta: fanOutDelta.length ? Math.max(...fanOutDelta.map((file) => file.delta)) : 0,
    maxFanOutAfter: fanOutDelta.length ? Math.max(...fanOutDelta.map((file) => file.after)) : 0,
    newCycles: addedValues(cycles(graphOf(beforeImports)), cycles(graphOf(afterImports))),
  };
}

export function computeImportGraphDelta({ cwd = process.cwd(), base, head }) {
  base = revision(cwd, base);
  head = revision(cwd, head);
  const changed = changedPaths(cwd, base, head);
  const changedHead = new Set(changed.map(({ newPath }) => newPath));
  const before = readTree(cwd, base, (file) => packageJson(file) || source(file));
  const after = readTree(
    cwd,
    head,
    (file) => packageJson(file) || (source(file) && changedHead.has(file)),
  );
  return graphDelta(before, after, changed);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { cwd: { type: "string" }, base: { type: "string" }, head: { type: "string" } },
  });
  process.stdout.write(JSON.stringify(computeImportGraphDelta(values)) + "\n");
}
