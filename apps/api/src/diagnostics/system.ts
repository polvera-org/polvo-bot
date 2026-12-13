import { listActiveRuns } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { prereleaseOf } from "@polvo/shared";
import { z } from "zod";

import type { ApiDeps } from "../deps.js";
import { ISOLATION_NOT_RUN } from "../ops/isolation.js";
import {
  readHelper,
  readPendingRequest,
  readStatus,
  requestDirOf,
  STATUS_DIR,
} from "../updates.js";
import { boundedPage, boundValue } from "./tools.js";

export const systemInput = z.strictObject({ refreshHealth: z.boolean().default(false) });

export async function readSystem(
  deps: ApiDeps,
  startedAt: Date,
  space: SpaceRef,
  refreshHealth: boolean,
): Promise<Record<string, unknown>> {
  const { kernel, version, redactor } = deps;
  const statusDir = deps.updates?.statusDir ?? STATUS_DIR;
  const release = prereleaseOf(version);
  const plugins = await Promise.all(
    kernel.status(space.id).map(async (plugin) => {
      const { pluginId, enabled, error, state, failures, health } = plugin;
      const signedIn = Object.hasOwn(deps.harnessLoginSlots ?? {}, pluginId)
        ? ((await deps.harnessLogin?.signedIn(pluginId, space.id)) ?? null)
        : null;
      return { pluginId, enabled, state, error, failures, health: health ?? null, signedIn };
    }),
  );
  const degraded = deps.spaces.degraded?.().find((row) => row.spaceId === space.id);
  return {
    version,
    build: release?.sha ?? null,
    channel: release ? "prerelease" : "release",
    branch: release?.branch ?? null,
    startedAt,
    uptimeMs: Date.now() - startedAt.getTime(),
    isolation: deps.isolation?.report() ?? ISOLATION_NOT_RUN,
    capacity: {
      ...deps.engine.runs.capacity(),
      spaceActiveRuns: (await listActiveRuns(space)).length,
    },
    spaceDegraded: degraded ? { error: degraded.error, since: degraded.since } : null,
    updates: {
      helper: readHelper(statusDir),
      current: boundValue(
        redactor.redactJson(
          readStatus(statusDir, (raw) => {
            deps.log.warn(
              { spaceId: space.id, bytes: raw.length },
              "diagnostics: invalid update status",
            );
          }),
        ),
        8192,
      ),
      pendingRequest: readPendingRequest(
        deps.updates?.requestDir ?? requestDirOf(deps.config.dataDir),
      ),
      history: boundedPage(
        redactor.redactJson((deps.updateHistory?.read() ?? []).reverse()),
        100,
        8192,
      ),
    },
    ...(refreshHealth
      ? {
          healthRefresh: {
            performed: false,
            message: "No live refresh was performed. Showing recorded plugin health.",
          },
        }
      : {}),
    plugins: boundedPage(redactor.redactJson(plugins), plugins.length, 24 * 1024),
    sandcrab: (await deps.sandcrab?.status()) ?? null,
  };
}
