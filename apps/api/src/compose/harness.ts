// The harness CLIs: their installer and sign-in, the setup screen's probe, the install at start,
// and why the sign-in is not offered.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createHarnessInstaller, createHarnessLogin, killUidProcesses } from "@polvo/engine";
import type { EgressProxy, HarnessInstaller, HarnessLogin, SpaceState } from "@polvo/engine";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import type { HarnessCheck } from "@polvo/shared";
import type { Logger } from "pino";

import type { ApiConfig } from "../config.js";
import type { ApiDeps } from "../deps.js";
import { harnessLoginRecipes, harnessRecipes, harnessesForProbe } from "../plugins/registry.js";

const PROBE_CACHE_MS = 60_000;

export interface HarnessServices {
  harnessInstaller: HarnessInstaller;
  /** The installer when this process manages the CLIs (the workspace container), else null. */
  managedBins: HarnessInstaller | null;
  harnessLogin: HarnessLogin;
  loginRecipes: ReturnType<typeof harnessLoginRecipes>;
}

/** The harness CLIs' installer and sign-in. `installer` and `login` replace them (tests). */
export function createHarnessServices(o: {
  config: ApiConfig;
  dataDir: string;
  egress: EgressProxy | null;
  log: Logger;
  /**
   * Where a space keeps a login file (Codex, Antigravity): its harness state folder and its run
   * user. Absent: those sign-ins are not offered.
   */
  spaceState?: (spaceId: string) => Promise<SpaceState>;
  installer?: HarnessInstaller;
  login?: HarnessLogin;
}): HarnessServices {
  const { config, dataDir, egress, log } = o;
  // In the workspace container this process installs the CLIs (design amendment 1), and the
  // plugins run `/opt/polvo-harness/<id>/current/<bin>` unless POLVO_*_BIN says otherwise. The new
  // CLI's `--version` runs as the reserved check uid, never a space's (review M3): the entrypoint
  // always sets it in the container. Elsewhere the owner installs.
  const managedHarness = config.workspaceContainer;
  const checkUid = config.harnessCheckUid ?? null;
  if (managedHarness && config.isolation === "users" && checkUid === null)
    throw new Error("POLVO_HARNESS_CHECK_UID is not set: the workspace entrypoint sets it from the image. Rebuild the image.");
  const harnessInstaller =
    o.installer ??
    createHarnessInstaller({
      managed: managedHarness,
      recipes: harnessRecipes(),
      log: log.child({ area: "harness-install" }),
      versionAs: managedHarness && checkUid !== null ? { uid: checkUid, gid: checkUid } : null,
      stopUid: killUidProcesses,
    });

  // "Log in with your Claude account" (and Codex's and Antigravity's): the CLI's own sign-in, run on this server as the reserved
  // sign-in uid (POLVO_HARNESS_LOGIN_UID, the image's `polvo-harness-login`), through the egress
  // proxy with the sign-in hosts only. Only in the workspace container with users isolation;
  // anywhere else the page says why and offers pasting a token. A missing uid (an image older
  // than this code) is not a boot error: the sign-in is just not offered.
  const loginUid = config.harnessLoginUid ?? null;
  const loginRecipes = harnessLoginRecipes();
  const harnessLogin =
    o.login ??
    createHarnessLogin({
      recipes: loginRecipes.map((r) => r.recipe),
      unavailable: harnessLoginUnavailable({
        managed: managedHarness,
        isolation: config.isolation,
        egress: egress !== null,
        loginUid,
      }),
      loginAs: loginUid !== null ? { uid: loginUid, gid: loginUid } : null,
      homeRoot: path.join(dataDir, "harness-login"),
      binPath: (id) => harnessInstaller.binPath(id),
      egress,
      stopUid: killUidProcesses,
      ...(o.spaceState ? { spaceState: o.spaceState } : {}),
      log: log.child({ area: "harness-login" }),
    });
  return { harnessInstaller, managedBins: managedHarness ? harnessInstaller : null, harnessLogin, loginRecipes };
}

/** `bins`: the harness CLIs by recipe id (`harnessBins`); an id left out is the plugin's default. */
export function createHarnessProbe(
  config: ApiConfig,
  bins: Readonly<Record<string, string | null>>,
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
        harnessesForProbe({ bins, searchPath, devLogin, buildPath }).map(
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
 * background, as if the owner had clicked Install. Never on a host that does not manage them. An
 * id no recipe has is a warning at boot, and skipped.
 */
export function autoInstallHarnesses(
  installer: Pick<HarnessInstaller, "ids" | "status" | "install">,
  ids: string[],
  log: Logger,
): void {
  const known = new Set(installer.ids());
  for (const id of ids) {
    if (!known.has(id)) {
      log.warn({ harness: id }, "POLVO_HARNESS_AUTO_INSTALL names a harness with no install recipe; it is skipped");
      continue;
    }
    void (async () => {
      const s = await installer.status(id);
      if (!s?.managed || s.installed !== null) return;
      log.info({ harness: id, version: s.pinned }, "installing a harness CLI at start (POLVO_HARNESS_AUTO_INSTALL)");
      await installer.install(id);
    })().catch((err: unknown) =>
      log.warn({ harness: id, err }, "harness CLI install at start did not begin"),
    );
  }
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
