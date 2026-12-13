import { lstat } from "node:fs/promises";

import type { EvalSubject } from "@polvo/base";
import type { EvalSubjectSource, SpaceRef } from "@polvo/kernel";
import { GIT_SHA_RE as fullSha, type StaticDelta } from "@polvo/shared";
import { hostGit } from "@polvo/workspaces";

export type ReadGit = (args: string[]) => Promise<string>;
/** A code subject with a verified baseline: `baseVersion` is the commit it changed from. */
export type Versioned = Pick<EvalSubject, "version"> & { baseVersion: string };

const safePath = (path: string) =>
  [...path].every((char) => char.charCodeAt(0) >= 32 && char !== "\u007f" && char !== "\uFFFD") &&
  path.split("/").every((part) => part && part !== "." && part !== "..");

export async function mirrorGit(directory: string): Promise<ReadGit | null> {
  const stat = await lstat(directory).catch(() => {
    // ignore: A mirror may not have been prepared in this space.
    return null;
  });
  if (!stat?.isDirectory()) return null;
  const read: ReadGit = async (args) => (await hostGit(directory, [
    "--literal-pathspecs", "-c", "core.attributesFile=/dev/null", ...args,
  ], { timeoutMs: 5_000 })).stdout;
  return (await read(["rev-parse", "--is-bare-repository"])).trim() === "true" ? read : null;
}

async function filesOf(read: ReadGit, from: string, to: string) {
  const raw = await read(["diff", "--name-status", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", from, to, "--"]);
  const fields = raw ? raw.split("\0") : [];
  if (fields.length && fields.pop() !== "") throw new Error("Incomplete file list");
  if (fields.length % 2 || fields.length > 600) throw new Error("Incomplete file list");
  const files: { status: string; path: string }[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const status = fields[i]!;
    const path = fields[i + 1]!;
    if (!/^[AMDT]$/.test(status) || !safePath(path)) throw new Error("Invalid file provenance");
    files.push({ status, path });
  }
  return files;
}

async function parentOf(read: ReadGit, subject: Versioned) {
  if (!fullSha.test(subject.version)) throw new Error("Invalid version");
  const [sha, parent] = (await read(["rev-list", "--parents", "-n", "1", subject.version, "--"])).trim().split(" ");
  if (sha !== subject.version || !parent || !fullSha.test(parent)) throw new Error("No parent");
  return parent;
}

function sourceLines(text: string): number {
  let block = false;
  let count = 0;
  for (const raw of text.split("\n")) {
    let line = raw.trim();
    if (block) {
      const end = line.indexOf("*/");
      if (end < 0) continue;
      block = false;
      line = line.slice(end + 2).trim();
    }
    if (line.startsWith("/*")) {
      const end = line.indexOf("*/", 2);
      block = end < 0;
      line = block ? "" : line.slice(end + 2).trim();
    }
    if (line && !line.startsWith("//")) count++;
  }
  return count;
}

type SourceChange = { path: string; before: string | null; after: string | null };
const sourcePath = /\.(?:tsx?|rs)$/;

async function scanSources(
  files: SourceChange[],
  contents: (sha: string, path: string) => Promise<string | null>,
  subject: Versioned,
): Promise<StaticDelta | null> {
  const largeFiles: StaticDelta["largeFiles"] = [];
  let lang: StaticDelta["lang"] = "generic";
  for (const { path, before, after } of files) {
    if (!safePath(path) || (before && !safePath(before)) || (after && !safePath(after))) return null;
    if (!path.endsWith(".rs")) lang = "ts";
    else if (lang === "generic") lang = "rust";
    const oldText = before ? await contents(subject.baseVersion, before) : "";
    const newText = after ? await contents(subject.version, after) : "";
    if (oldText === null || newText === null || [oldText, newText].some((text) => text.includes("\0") || text.includes("\uFFFD"))) return null;
    const linesBefore = sourceLines(oldText);
    const linesAfter = sourceLines(newText);
    if (Math.max(linesBefore, linesAfter) > 500)
      largeFiles.push({ path, linesBefore, linesAfter, linesDelta: linesAfter - linesBefore });
  }
  return {
    lang, largeFiles, largeFilesGrown: largeFiles.filter((file) => file.linesDelta > 0).length,
    eslint: null, importGraph: null,
    eslintUnavailableReason: lang === "ts" ? "no_local_eslint" : lang === "rust" ? "not_applicable_rust" : "not_applicable_generic",
  };
}

export async function bareStatic(read: ReadGit, subject: Versioned): Promise<StaticDelta | null> {
  const parent = await parentOf(read, subject);
  if (parent !== subject.baseVersion) return null;
  const files = (await filesOf(read, parent, subject.version))
    .filter(({ path }) => sourcePath.test(path))
    .map(({ path, status }) => ({ path, before: status === "A" ? null : path, after: status === "D" ? null : path }));
  return scanSources(files, (sha, path) => read(["cat-file", "blob", `${sha}:${path}`]), subject);
}

export async function remoteStatic(source: EvalSubjectSource, space: SpaceRef, subject: EvalSubject & Versioned): Promise<StaticDelta | null> {
  if (!source.changedFiles || !source.fileText) return null;
  const files = await source.changedFiles(space, subject);
  if (!files) return null;
  const sources = files.filter(({ path, before }) => sourcePath.test(path) || (before && sourcePath.test(before)));
  if (sources.length > 40) return null;
  return scanSources(sources, (sha, path) => source.fileText!(space, subject, sha, path), subject);
}

const excluded = /(?:^|\/)(?:tests?|docs|changes|__tests__)(?:\/|$)|\.(?:test|spec)\.|\.(?:md|lock)$|(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/i;

async function removedRanges(read: ReadGit, base: string, head: string, path: string) {
  const diff = await read(["diff", "-U0", "--no-color", "--no-renames", "--no-ext-diff", "--no-textconv", base, head, "--", path]);
  if (!diff || /^Binary files /m.test(diff)) throw new Error("Missing text hunks");
  const ranges = [];
  for (const line of diff.split("\n")) {
    if (!line.startsWith("@@")) continue;
    const range = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line);
    if (!range) throw new Error("Malformed hunk");
    const start = Number(range[1]);
    const size = Number(range[2] ?? 1);
    if (size === 0) continue;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || start < 1 || size > 2000)
      throw new Error("Invalid blame range");
    ranges.push({ start, size });
  }
  return ranges;
}

export async function blamedLines(read: ReadGit, subject: Versioned, changedFiles: number | undefined): Promise<(string | null)[] | null> {
  const base = await parentOf(read, subject);
  if (base !== subject.baseVersion) return null;
  const files = await filesOf(read, base, subject.version);
  if (files.length !== changedFiles || files.length > 30) return null;
  const shas: string[] = [];
  for (const { path, status } of files) {
    if (status === "A" || excluded.test(path)) continue;
    for (const { start, size } of await removedRanges(read, base, subject.version, path)) {
      if (shas.length + size > 2000) return null;
      const output = await read(["blame", "-w", "-M", "--line-porcelain", "-L", `${start},+${size}`, base, "--", path]);
      const lines = [...output.matchAll(/^([a-f0-9]{40}) \d+ (\d+)(?: \d+)?$/gm)];
      if (lines.length !== size || lines.some((match, index) => Number(match[2]) !== start + index)) return null;
      shas.push(...lines.map((match) => match[1]!));
    }
  }
  const bulk = new Set<string>();
  const distinct = new Set(shas);
  if (distinct.size > 20) return null;
  for (const sha of distinct) {
    if (!fullSha.test(sha)) return null;
    const names = await read(["diff-tree", "--root", "-m", "--no-renames", "--no-commit-id", "--name-only", "-r", "-z", sha, "--"]);
    const paths = names.split("\0");
    if (paths.pop() !== "" || !paths.length || paths.some((path) => !safePath(path))) return null;
    if (new Set(paths).size > 30) bulk.add(sha);
  }
  // Keep excluded lines in the denominator.
  return shas.map((sha) => bulk.has(sha) ? null : sha);
}
