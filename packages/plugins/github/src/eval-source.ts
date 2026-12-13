// The GitHub plugin's evaluated subjects (evals seam, #602): a merged pull request, confirmed,
// read as judge sections, and mined for the defects it escaped. Reads only, through the work
// service's existing methods.
import type { EvalSubject } from "@polvo/base";
import type { EvalBlame, EvalChangedFile, EvalContent, EvalSubjectSource, SpaceRef } from "@polvo/kernel";

import { escapedDefects } from "./eval-defects.js";
import { baselineOf, canonicalGithubRef, mergedPull, splitGithubRef } from "./eval-provenance.js";
import { prEvalSections } from "./eval-sections.js";
import type { GitHubWorkService } from "./work.js";

const MAX_DIFF_BYTES = 256 * 1024;
const MAX_FILES = 300;
const INCOMPLETE_DIFF = "GitHub did not provide a complete diff.";

type Patch = Awaited<ReturnType<GitHubWorkService["pullDiff"]>>["items"][number];

function completePatch({ patch, additions, deletions }: Patch): boolean {
  if (!patch?.startsWith("@@ ")) return false;
  const lines = patch.split("\n");
  return lines.filter((line) => line.startsWith("+")).length === additions &&
    lines.filter((line) => line.startsWith("-")).length === deletions;
}

export function createGithubEvalSource(work: GitHubWorkService): EvalSubjectSource {
  return {
    id: "github",
    canonicalRef: canonicalGithubRef,

    async confirm(space: SpaceRef, ref: string): Promise<EvalSubject | null> {
      const { repo, number } = splitGithubRef(ref);
      const pull = await work.pullDetail(space, repo, number);
      const merge = mergedPull(repo, number, pull);
      if (!merge) return null;
      const parents = await work.mergeParents(space, repo, merge.version).catch(() => {
        // ignore: Confirmed merge provenance is sufficient for Tier 1 even without commit metadata.
        return null;
      });
      return { ...merge, baseVersion: baselineOf(merge.version, parents, pull.commits) };
    },

    async content(space: SpaceRef, subject: EvalSubject): Promise<EvalContent> {
      const { repo, number } = splitGithubRef(subject.ref);
      const pull = await work.pullDetail(space, repo, number);
      if (mergedPull(repo, number, pull)?.version !== subject.version)
        return { status: "incomplete", message: "The merge changed while it was read." };
      const snapshot = await work.pullDiff(space, repo, number);
      if (snapshot.truncated || snapshot.items.length !== pull.changed_files || snapshot.items.length > MAX_FILES ||
          snapshot.items.some((file) => !completePatch(file)))
        return { status: "incomplete", message: INCOMPLETE_DIFF };
      const diff = snapshot.items
        .map(({ filename, patch }) => `diff --git a/${filename} b/${filename}\n--- a/${filename}\n+++ b/${filename}\n${patch ?? ""}`)
        .join("\n");
      if (Buffer.byteLength(diff) > MAX_DIFF_BYTES)
        return { status: "incomplete", message: "The diff exceeded the fixture size limit." };
      if (!snapshot.items.length) return { status: "empty" };
      const { sections, redact } = prEvalSections({
        repo,
        number,
        changedFiles: snapshot.items.length,
        additions: pull.additions ?? snapshot.items.reduce((sum, file) => sum + file.additions, 0),
        deletions: pull.deletions ?? snapshot.items.reduce((sum, file) => sum + file.deletions, 0),
        title: pull.title,
        body: pull.body ?? "",
        diff,
        diffStats: snapshot.items.map(({ filename, additions, deletions }) => ({ path: filename, additions, deletions })),
        issues: [],
        identities: [pull.user?.login, pull.user?.id, pull.head.ref],
      });
      return { status: "complete", sections, redact };
    },

    async defectLinks(space: SpaceRef, subject: EvalSubject, blame?: EvalBlame) {
      const { repo, number } = splitGithubRef(subject.ref);
      const pull = await work.pullDetail(space, repo, number);
      return escapedDefects(work, space, subject, pull, blame);
    },

    repository: (subject) => splitGithubRef(subject.ref).repo,

    async changedFiles(space: SpaceRef, subject: EvalSubject): Promise<EvalChangedFile[] | null> {
      if (!subject.baseVersion) return null;
      const files = await work.mergeFiles(space, splitGithubRef(subject.ref).repo, subject.baseVersion, subject.version);
      if (!files) return null;
      const out: EvalChangedFile[] = [];
      for (const file of files) {
        if (file.status === "renamed" && !file.previous_filename) return null;
        out.push({
          path: file.filename,
          before: file.status === "added" ? null : file.status === "renamed" ? file.previous_filename! : file.filename,
          after: file.status === "removed" ? null : file.filename,
        });
      }
      return out;
    },

    fileText: (space, subject, version, path) => work.sourceFile(space, splitGithubRef(subject.ref).repo, version, path),
  };
}
