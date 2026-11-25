// The harness CLIs: the setup screen's probe, the install at start, and why the sign-in is not offered.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { HarnessInstaller } from "@polvo/engine";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import type { HarnessCheck } from "@polvo/shared";
import type { Logger } from "pino";

import type { ApiConfig } from "../config.js";
import type { ApiDeps } from "../deps.js";
import { harnessesForProbe } from "../plugins/registry.js";

const PROBE_CACHE_MS = 60_000;

export function createHarnessProbe(
  config: ApiConfig,
  bins: { claude: string | null; cursor: string | null },
  buildPath: string[],
): ApiDeps["harnessProbe"] {
  let cached: { at: number; value: HarnessCheck[] } | null = null;
  let inFlight: Promise<HarnessCheck[]> | null = null;
  const host = config.hostEnv;
  const searchPath = host.path;
  const devLogin = config.isolation === "none" && host.home && host.user ? { home: host.home, user: host.user } : null;

  async function probeAll(): Promise<HarnessCheck[]> {
    const home = mkdtempSync(path.join(tmpdir(), "polvo-probe-"));
    try {
      const probeEnv = buildHarnessEnv({ home, tmpdir: home });
      const results = await Promise.all(
        harnessesForProbe({ claudeBin: bins.claude, cursorBin: bins.cursor, searchPath, devLogin, buildPath }).map(
          async (h) => ({ h, health: await h.probe({ env: probeEnv }) }),
        ),
      );
      return results.map(({ h, health }) => ({
        id: h.id,
        name: h.name,
        installed: health.status === "ok" || Boolean(health.version),
        version: health.version ?? null,
        ready: health.status === "ok",
        hint: health.status === "ok" ? null : health.message,
      }));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  return async ({ recheck }) => {
    if (!recheck && cached && Date.now() - cached.at < PROBE_CACHE_MS) return cached.value;
    inFlight ??= probeAll().finally(() => {
      inFlight = null;
    });
    const value = await inFlight;
    cached = { at: Date.now(), value };
    return value;
  };
}

/**
 * `POLVO_HARNESS_AUTO_INSTALL`: each named CLI with nothing installed yet is installed in the
 * background, as if the owner had clicked Install. Never on a host that does not manage them.
 */
export function autoInstallHarnesses(installer: HarnessInstaller, ids: string[], log: Logger): void {
  for (const id of ids)
    void (async () => {
      const s = await installer.status(id);
      if (!s?.managed || s.installed !== null) return;
      log.info({ harness: id, version: s.pinned }, "installing a harness CLI at start (POLVO_HARNESS_AUTO_INSTALL)");
      await installer.install(id);
    })().catch((err: unknown) =>
      log.warn({ harness: id, err: err instanceof Error ? err.message : String(err) }, "harness CLI install at start did not begin"),
    );
}

/** Why the harness sign-in is not offered on this server, or null when it is. */
export function harnessLoginUnavailable(o: {
  managed: boolean;
  isolation: ApiConfig["isolation"];
  egress: boolean;
  loginUid: number | null;
}): string | null {
  return !o.managed
    ? "Signing in from this page works when polvo runs in its workspace container. On this machine, paste a token instead."
    : o.isolation !== "users" || !o.egress
      ? "Signing in from this page needs the workspace container's isolation. Paste a token instead."
      : o.loginUid === null
        ? "This server has no sign-in user (POLVO_HARNESS_LOGIN_UID): update the polvo image, or paste a token instead."
        : null;
}
