// Opening and closing spaces: the boot loop, the degraded set (H-03) and its retry on a request.
import type { Automations } from "@polvo/automations";
import { errorMessage } from "@polvo/base";
import type { Engine } from "@polvo/engine";
import type { Kernel, SpaceRef } from "@polvo/kernel";
import type { FastifyRequest } from "fastify";
import type { Logger } from "pino";

import type { ApiConfig } from "../config.js";
import type { ApiDeps } from "../deps.js";
import { ensureHarnessUser } from "../ops/harness-user.js";

export interface SpaceOpenerDeps {
  config: ApiConfig;
  kernel: Kernel;
  engine: Engine;
  automations: Automations;
  log: Logger;
}

export interface SpaceOpener extends Required<ApiDeps["spaces"]> {
  /** Opens every active space at boot. One that cannot open is logged and kept degraded. */
  openAll(active: SpaceRef[]): Promise<void>;
  /** A `preHandler` hook: retries a degraded space when a request for it arrives. */
  retryHook(req: FastifyRequest): Promise<void>;
}

export function createSpaceOpener({ config, kernel, engine, automations, log }: SpaceOpenerDeps): SpaceOpener {
  const opened = new Set<string>();
  /** Opens in progress, so a retry and a request never open one space twice at once. */
  const opening = new Map<string, Promise<void>>();
  /** Spaces whose open failed (H-03): kept degraded, retried on their next request. */
  const degraded = new Map<string, { space: SpaceRef; error: string; since: string }>();
  /** Undoes a half-done open, so the next try starts clean. Each step ignores "was not open". */
  const undoOpen = async (spaceId: string) => {
    await automations.closeSpace(spaceId).catch(() => undefined); // ignore: rollback, the open's error is thrown
    await engine.closeSpace(spaceId).catch(() => undefined); // ignore: rollback, the open's error is thrown
    await kernel.closeSpace(spaceId).catch(() => undefined); // ignore: rollback, the open's error is thrown
  };

  const open = (space: SpaceRef): Promise<void> => {
    if (opened.has(space.id)) return Promise.resolve();
    const running = opening.get(space.id);
    if (running) return running;
    const p = (async () => {
      try {
        await ensureHarnessUser(config, space);
        await kernel.openSpace(space);
        // `engine.openSpace` runs each extension's recovery (orchestration) before its own.
        await engine.openSpace(space);
        await automations.openSpace(space);
      } catch (err) {
        await undoOpen(space.id);
        throw err;
      }
      opened.add(space.id);
      if (degraded.delete(space.id)) log.info({ spaceId: space.id, space: space.slug }, "space opened on retry");
    })().finally(() => opening.delete(space.id));
    opening.set(space.id, p);
    return p;
  };

  return {
    open,
    async close(spaceId) {
      if (!opened.has(spaceId)) return;
      opened.delete(spaceId);
      await automations.closeSpace(spaceId);
      await engine.closeSpace(spaceId);
      await kernel.closeSpace(spaceId);
    },
    degraded: () => [...degraded.values()].map((d) => ({ spaceId: d.space.id, error: d.error, since: d.since })),
    // Every active space, recovered. One space that cannot open (a broken plugin's host part, a
    // recovery that throws) is logged and kept degraded; the rest boot (H-03).
    async openAll(active) {
      for (const space of active) {
        try {
          await open(space);
        } catch (err) {
          degraded.set(space.id, { space, error: errorMessage(err), since: new Date().toISOString() });
          log.error({ err, spaceId: space.id, space: space.slug }, "space failed to open at boot: degraded, retried on its next request");
        }
      }
    },
    // A degraded space is retried when a request for it arrives (after the guard has set `req.space`).
    async retryHook(req) {
      const space = req.space;
      if (!space || !degraded.has(space.id)) return;
      try {
        await open(space);
      } catch (err) {
        const d = degraded.get(space.id);
        if (d) d.error = errorMessage(err);
        log.warn({ err, spaceId: space.id, space: space.slug }, "degraded space still does not open");
      }
    },
  };
}
