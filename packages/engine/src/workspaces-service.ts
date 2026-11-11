// Workspaces a plugin owns (contract G3, design §6.2), provided as the `ManagedWorkspaces` service.
// One per (plugin, key), always a clone, network off, cloned and pushed with the credential in the
// plugin's slot. The clone URL is checked like any other; a loopback host is allowed only when it
// is the host's own `POLVO_GITHUB_GIT_BASE` (fake GitHub in tests).
import type { Logger, ManagedWorkspaceService, SpaceRef } from "@polvo/kernel";
import {
  findManagedWorkspace,
  getCredentialBySlot,
  insertManagedWorkspace,
  setWorkspaceArchived,
  setWorkspaceStatus,
} from "@polvo/db";
import { classifyRemoteUrl, isWorkspaceError, stripUserInfo } from "@polvo/workspaces";
import type { Workspaces } from "@polvo/workspaces";

import { inSpace } from "./core/context.js";
import type { EngineConfig, Spaces } from "./core/context.js";
import { EngineError } from "./core/errors.js";
import type { SecretRedactor } from "./redact/index.js";
import type { SessionActions } from "./sessions/actions.js";

export interface ManagedWorkspacesDeps {
  config: EngineConfig;
  spaces: Spaces;
  workspaces: Workspaces;
  actions: Pick<SessionActions, "prepareWorkspace">;
  redactor: SecretRedactor;
  log: Logger;
  /** Contract G8, wired by `publish.ts`. Absent: refused. */
  publishFix?: ManagedWorkspaceService["publishFix"];
  /** Design §6.9, wired by `publish.ts`. Absent: refused. */
  fixCheckout?: Pick<ManagedWorkspaceService, "commitFix" | "discardFix">;
}

const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1|0\.0\.0\.0)$/i;
const PRIVATE_HOST =
  /^(10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|\[?f[cd][0-9a-f:]*\]?|\[?fe80:[0-9a-f:]*\]?)$/i;

/**
 * Throws EngineError("invalid") unless `url` is a remote a managed workspace may clone: https or
 * ssh to a public host, or anything under the configured git base (fake GitHub).
 */
export function checkManagedCloneUrl(url: string, gitBase: string | null | undefined): void {
  if (gitBase && (url === gitBase || url.startsWith(gitBase.endsWith("/") ? gitBase : `${gitBase}/`)))
    return;
  try {
    const kind = classifyRemoteUrl(url, { allowLocal: false });
    if (kind === "https" || /^ssh:\/\//i.test(url)) {
      const host = new URL(url).hostname;
      if (LOOPBACK_HOST.test(host) || PRIVATE_HOST.test(host))
        throw new EngineError("invalid", "A managed workspace cannot clone from a private address.");
    }
  } catch (err) {
    if (err instanceof EngineError) throw err;
    if (isWorkspaceError(err)) throw new EngineError("invalid", err.message);
    throw err;
  }
}

export function createManagedWorkspaces(d: ManagedWorkspacesDeps): ManagedWorkspaceService {
  const { config, spaces, workspaces, redactor } = d;

  return {
    async ensure(space, q) {
      if (!q.pluginId || !q.key || !q.credentialSlot)
        throw new EngineError("invalid", "A managed workspace needs a plugin, a key and a slot.");
      checkManagedCloneUrl(q.cloneUrl, config.githubGitBase);
      const found = await inSpace(space, (db) => findManagedWorkspace(db, q.pluginId, q.key));
      if (found) {
        if (found.archivedAt) await inSpace(space, (db) => setWorkspaceArchived(db, found.id, false));
        if (found.status !== "ready") await d.actions.prepareWorkspace(space, found.id);
        return { workspaceId: found.id };
      }
      const credentialId = await inSpace(
        space,
        async (db) => (await getCredentialBySlot(db, q.pluginId, q.credentialSlot))?.id ?? null,
      );
      const row = await inSpace(space, async (db) => {
        const made = await insertManagedWorkspace(db, {
          pluginId: q.pluginId,
          key: q.key,
          name: q.name,
          cloneUrl: q.cloneUrl,
          remoteUrl: stripUserInfo(q.cloneUrl),
          network: "off",
          cloneCredentialId: credentialId,
          pushCredentialId: credentialId,
        });
        // Lost a race with another ensure: that one's row.
        return made ?? (await findManagedWorkspace(db, q.pluginId, q.key));
      });
      if (!row) throw new EngineError("conflict", "The managed workspace could not be created.");
      const ready = await d.actions.prepareWorkspace(space, row.id);
      if (ready?.status !== "ready")
        d.log.warn(
          { workspaceId: row.id, detail: redactor.redact(ready?.statusDetail ?? "") },
          "a managed workspace is not ready",
        );
      return { workspaceId: row.id };
    },

    async remove(space: SpaceRef, q) {
      const found = await inSpace(space, (db) => findManagedWorkspace(db, q.pluginId, q.key));
      if (!found) return;
      await inSpace(space, async (db) => {
        await setWorkspaceArchived(db, found.id, true);
        // A later `ensure` clones again.
        await setWorkspaceStatus(db, found.id, "cloning");
      });
      const rt = await spaces.resolve(space);
      await workspaces
        .removeMirror(spaces.paths(rt).mirror(found.id))
        .catch((err: unknown) =>
          d.log.warn({ workspaceId: found.id, err: redactor.redactError(err) }, "could not remove a mirror"),
        );
    },

    publishFix(space, q) {
      if (!d.publishFix)
        return Promise.reject(new EngineError("unavailable", "Publishing fixes is not available."));
      return d.publishFix(space, q);
    },

    commitFix(space, q) {
      if (!d.fixCheckout)
        return Promise.reject(new EngineError("unavailable", "Committing fixes is not available."));
      return d.fixCheckout.commitFix(space, q);
    },

    discardFix(space, q) {
      if (!d.fixCheckout)
        return Promise.reject(new EngineError("unavailable", "Discarding fixes is not available."));
      return d.fixCheckout.discardFix(space, q);
    },
  };
}
