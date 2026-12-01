/**
 * Deploy validation (PAGE-2), after ref-a `validate.ts`. One pass over the entries of a build
 * output, from an archive (`readTar`) or a directory walk (`readDirectory`):
 *
 *   path rules → counts and sizes → type, sniff, UTF-8, JSON → markup scan → secret scan
 *   → the bytes go to the sink (staging), which hashes them.
 *
 * Caps, broken archives and links stop at once. Problems with single files are collected (up to
 * `MAX_ISSUES`) so the agent can fix them in one go. Any problem means `DeployRejected` and the
 * caller discards the staging directory: a deploy is never created from refused output.
 */
import { createHash } from "node:crypto";

import { DeployRejected, FatalIssue, MAX_ISSUES, type DeployIssue } from "./errors.js";
import { checkContent, findSecret } from "./content.js";
import type { FileDigest } from "./fsafe.js";
import type { DeployLimits } from "./limits.js";
import { a11yWarnings, markupIssue, scanHtml, scanXml, type A11yWarning } from "./markup.js";
import { deployPathIssue, entrySegments, PathSet } from "./paths.js";
import type { TreeEntry } from "./tar.js";

export type DeploySink = (path: string, data: Buffer) => Promise<FileDigest>;

export interface ValidateOptions {
  limits: DeployLimits;
  /** True when the text contains a known secret value (the engine's redactor). */
  containsSecret?: (text: string, ext: string) => boolean;
}

export interface ValidatedDeploy {
  /** Deploy-relative path → digest. */
  files: Record<string, FileDigest>;
  /** sha256 over the sorted `path:sha256` lines. */
  checksum: string;
  fileCount: number;
  sizeBytes: number;
  /** Advisory accessibility findings; they never block. */
  warnings: A11yWarning[];
}

/** sha256 over `path:sha256\n` lines sorted by path (the `page_deployments.checksum` rule). */
export function deployChecksum(files: Record<string, FileDigest>): string {
  const hash = createHash("sha256");
  for (const path of Object.keys(files).sort()) hash.update(`${path}:${files[path]!.sha256}\n`);
  return hash.digest("hex");
}

export async function validateEntries(
  source: AsyncIterable<TreeEntry>,
  sink: DeploySink,
  opts: ValidateOptions,
): Promise<ValidatedDeploy> {
  const { limits } = opts;
  const paths = new PathSet();
  const issues: DeployIssue[] = [];
  const warnings: A11yWarning[] = [];
  const files: Record<string, FileDigest> = {};
  let fileCount = 0;
  let sizeBytes = 0;

  const note = (issue: DeployIssue) => {
    issues.push(issue);
    if (issues.length >= MAX_ISSUES) throw new DeployRejected(issues);
  };

  try {
    for await (const entry of source) {
      const isDir = entry.type === "dir";
      const segments = entrySegments(entry.path, isDir);
      if (!Array.isArray(segments)) {
        // A path that escapes the site makes the whole archive suspect.
        if (segments.reason === "path_traversal" || segments.reason === "absolute_path") throw new FatalIssue(segments);
        note(segments);
        continue;
      }
      if (segments.length === 0) {
        if (!isDir) note({ reason: "path_invalid", message: "The site has a file without a name." });
        continue;
      }
      paths.add(segments, isDir, entry.path);
      const pathIssue = deployPathIssue(segments, entry.path, limits.maxDepth);
      if (pathIssue) {
        note(pathIssue);
        continue;
      }
      if (entry.type === "dir") continue;

      const file = segments.join("/");
      if (++fileCount > limits.maxFiles) {
        throw new FatalIssue({ reason: "too_many_files", message: `The site has more than ${limits.maxFiles} files.` });
      }
      if (entry.data.length > limits.maxFileBytes) {
        throw new FatalIssue({ reason: "file_too_large", message: `"${file}" is larger than ${limits.maxFileBytes} bytes.`, file });
      }
      sizeBytes += entry.data.length;
      if (sizeBytes > limits.maxTotalBytes) {
        throw new FatalIssue({ reason: "deploy_too_large", message: `The site is larger than ${limits.maxTotalBytes} bytes.` });
      }

      const checked = checkContent(file, entry.data);
      if (!checked.ok) {
        note(checked.issue);
        continue;
      }
      const { ext, text } = checked;
      if (text !== null) {
        let markup = null;
        if (ext === "html") {
          const scanned = scanHtml(text);
          markup = scanned.issue;
          warnings.push(...a11yWarnings(file, scanned.facts));
        } else if (ext === "svg") markup = scanXml(text, { svg: true });
        else if (ext === "xml") markup = scanXml(text, { svg: false });
        if (markup) {
          note(markupIssue(file, markup));
          continue;
        }
        const secret = findSecret(text);
        if (secret) {
          note({
            reason: "secret",
            message: `Something that looks like a ${secret.kind} is in "${file}" line ${secret.line}. Remove it and rebuild.`,
            file,
            line: secret.line,
          });
          continue;
        }
        if (opts.containsSecret?.(text, ext)) {
          note({ reason: "secret", message: `"${file}" contains one of the space's secrets. Remove it and rebuild.`, file });
          continue;
        }
      }
      if (issues.length === 0) files[file] = await sink(file, entry.data);
    }
  } catch (err) {
    if (err instanceof FatalIssue) throw new DeployRejected([...issues, err.issue]);
    throw err;
  }

  if (!files["index.html"] && issues.length === 0) {
    note({ reason: "index_missing", message: "The site has no index.html at its root." });
  }
  if (issues.length > 0) throw new DeployRejected(issues);
  return { files, checksum: deployChecksum(files), fileCount, sizeBytes, warnings };
}
