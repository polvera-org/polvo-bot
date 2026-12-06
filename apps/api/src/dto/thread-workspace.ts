// The composer's strip (`GET /api/threads/:id/workspace`): the engine's view of a chat's setup as
// the wire shape.
import type { ThreadWorkspace } from "@polvo/engine";
import { MAX_PICKED_FOLDERS, sessionChanges } from "@polvo/shared";
import type { ThreadWorkspaceDto } from "@polvo/shared";

const STATUS = { ready: "ready", cloning: "cloning" } as const;

export function threadWorkspaceDto(v: ThreadWorkspace): ThreadWorkspaceDto {
  return {
    harness: v.harness,
    model: v.model,
    folders: v.folders.map((f) => {
      const changes = sessionChanges.safeParse(f.changes);
      return {
        workspaceId: f.workspace.id,
        name: f.workspace.name,
        // A folder with no base branch is not a git repository (a plain folder), once it is ready.
        kind: f.workspace.baseBranch || f.workspace.status !== "ready" ? "git" : "plain",
        primary: f.primary,
        baseBranch: f.baseBranch,
        defaultBaseBranch: f.workspace.baseBranch,
        branch: f.branch,
        remoteBranch: f.remoteBranch,
        behind: f.behind,
        ahead: f.ahead,
        changes: changes.success ? changes.data : "none",
        status: f.workspace.archivedAt
          ? "archived"
          : (STATUS[f.workspace.status as keyof typeof STATUS] ?? "failed"),
      };
    }),
    agentDefaults: v.agentDefaults,
    maxFolders: v.extraDirs ? MAX_PICKED_FOLDERS : 1,
  };
}
