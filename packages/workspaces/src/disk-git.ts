// Git status of the owner's folder, read-only (filled by F-21; docs/plans/folders-tab.plan.mdx,
// "git, read-only, fixed argv"). Stub with the final signatures: not a repository, nothing ignored.
import type { WsCore } from "./core.js";

export type DiskGitStatus = "modified" | "added" | "deleted" | "untracked" | "conflicted";

export interface DiskGitSummary {
  /** null: detached. */
  branch: string | null;
  /** null: no commit yet. */
  head: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  changed: number;
  untracked: number;
  conflicted: number;
  /** The status was cut by its output cap or its timeout. */
  partial: boolean;
}

export interface DiskGitResult {
  summary: DiskGitSummary;
  byPath: Map<string, DiskGitStatus>;
  partial: boolean;
}

export type HeadBlobKind = "text" | "binary" | "too_large" | "hidden" | "submodule";

export interface HeadBlob {
  kind: HeadBlobKind;
  bytes: number;
  data?: Buffer;
}

export function createDiskGitOps(_core: WsCore) {
  return {
    async gitStatus(_o: { root: string }): Promise<DiskGitResult | null> {
      return null;
    },
    async checkIgnored(_o: { root: string; paths: string[] }): Promise<Set<string>> {
      return new Set();
    },
    async headBlob(_o: { root: string; path: string; maxBytes: number }): Promise<HeadBlob | null> {
      return null;
    },
  };
}
