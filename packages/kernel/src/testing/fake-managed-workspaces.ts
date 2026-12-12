// In-memory `ManagedWorkspaces` and `BundledAgents` (contract G2, G3, G8). `ensure` is
// idempotent per (space, pluginId, key), like the unique index it stands in for. `publishFix`
// records the call and answers with a made-up PR, or throws what `refuseNext` was given.
// `commitFix` and `discardFix` record the call; `commitNext` sets what the next commit answers.
// `fixPatch` answers what `patchNext` queued, one per call, then an empty patch.
import { randomUUID } from "node:crypto";

import type { BundledAgentService, ManagedWorkspaceService } from "../services.js";

type EnsureQuery = Parameters<ManagedWorkspaceService["ensure"]>[1];
type PublishQuery = Parameters<ManagedWorkspaceService["publishFix"]>[1];

export interface FakeManagedWorkspace extends EnsureQuery {
  spaceId: string;
  workspaceId: string;
}

export interface FakeManagedWorkspaces extends ManagedWorkspaceService {
  /** Live managed workspaces. */
  workspaces: FakeManagedWorkspace[];
  /** Every `publishFix`, in order. */
  published: ({ spaceId: string } & PublishQuery)[];
  /** The next `publishFix` throws this instead of publishing. */
  refuseNext(err: Error): void;
  /** Every `commitFix`, in order. */
  commits: ({ spaceId: string } & CommitQuery)[];
  /** Every `discardFix`, in order. */
  discarded: ({ spaceId: string } & DiscardQuery)[];
  /** What the next `commitFix` answers. Default: a made-up sha and one file. */
  commitNext(result: { sha: string | null; files: number; outside?: string[] }): void;
  /** Queues what the next `fixPatch` calls answer, in order. Default: an empty patch. */
  patchNext(...results: { patch: string; truncated?: boolean }[]): void;
  /** Every `fixPatch`, in order. */
  patchReads: ({ spaceId: string } & PatchQuery)[];
}

type CommitQuery = Parameters<ManagedWorkspaceService["commitFix"]>[1];
type DiscardQuery = Parameters<ManagedWorkspaceService["discardFix"]>[1];
type PatchQuery = Parameters<ManagedWorkspaceService["fixPatch"]>[1];

const fakeSha = () => randomUUID().replaceAll("-", "").padEnd(40, "0").slice(0, 40);

export function createFakeManagedWorkspaces(): FakeManagedWorkspaces {
  const workspaces: FakeManagedWorkspace[] = [];
  const published: FakeManagedWorkspaces["published"] = [];
  const commits: FakeManagedWorkspaces["commits"] = [];
  const discarded: FakeManagedWorkspaces["discarded"] = [];
  let refusal: Error | null = null;
  let nextCommit: { sha: string | null; files: number; outside?: string[] } | null = null;
  const patches: { patch: string; truncated: boolean }[] = [];
  const patchReads: FakeManagedWorkspaces["patchReads"] = [];
  const find = (spaceId: string, pluginId: string, key: string) =>
    workspaces.findIndex((w) => w.spaceId === spaceId && w.pluginId === pluginId && w.key === key);
  return {
    workspaces,
    published,
    refuseNext(err) {
      refusal = err;
    },
    ensure(space, q) {
      const at = find(space.id, q.pluginId, q.key);
      if (at >= 0) return Promise.resolve({ workspaceId: workspaces[at]!.workspaceId });
      const row = { ...q, spaceId: space.id, workspaceId: randomUUID() };
      workspaces.push(row);
      return Promise.resolve({ workspaceId: row.workspaceId });
    },
    remove(space, q) {
      const at = find(space.id, q.pluginId, q.key);
      if (at >= 0) workspaces.splice(at, 1);
      return Promise.resolve();
    },
    publishFix(space, q) {
      if (refusal) {
        const err = refusal;
        refusal = null;
        return Promise.reject(err);
      }
      published.push({ spaceId: space.id, ...q });
      const prNumber = 1000 + published.length;
      return Promise.resolve({
        prUrl: `https://example.invalid/pull/${prNumber}`,
        prNumber,
        pushedSha: fakeSha(),
      });
    },
    commits,
    discarded,
    commitNext(result) {
      nextCommit = result;
    },
    commitFix(space, q) {
      commits.push({ spaceId: space.id, ...q });
      const out = { outside: [], ...(nextCommit ?? { sha: fakeSha(), files: 1 }) };
      nextCommit = null;
      return Promise.resolve(out);
    },
    patchReads,
    patchNext(...results) {
      for (const r of results) patches.push({ patch: r.patch, truncated: r.truncated ?? false });
    },
    fixPatch(space, q) {
      patchReads.push({ spaceId: space.id, ...q });
      return Promise.resolve(patches.shift() ?? { patch: "", truncated: false });
    },
    discardFix(space, q) {
      discarded.push({ spaceId: space.id, ...q });
      return Promise.resolve();
    },
  };
}

export interface FakeBundledAgents extends BundledAgentService {
  /** Installed agents by `<spaceId>:<pluginId>/<key>`. */
  agents: Map<string, string>;
}

export function createFakeBundledAgents(): FakeBundledAgents {
  const agents = new Map<string, string>();
  return {
    agents,
    ensure(space, q) {
      const k = `${space.id}:${q.pluginId}/${q.key}`;
      let agentId = agents.get(k);
      if (!agentId) {
        agentId = randomUUID();
        agents.set(k, agentId);
      }
      return Promise.resolve({ agentId });
    },
  };
}
