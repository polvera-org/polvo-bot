// What `createApp` needs, injected. `assemble` (src/compose.ts) builds the real ones; the tests
// build the same packages over fakes. The API constructs none of these itself, so a route can
// only reach a package through what is listed here.
import type { Automations } from "@polvo/automations";
import type { Catalog } from "@polvo/bundles";
import type { CredentialStore, Engine, HarnessInstaller, HarnessLogin, IsolationSelfTest } from "@polvo/engine";
import type { Kernel, Redactor, SpaceRef } from "@polvo/kernel";
import type { PagesService } from "@polvo/pages";
import type { createAssist } from "@polvo/router";
import type { HarnessCheck } from "@polvo/shared";
import type { Workspaces } from "@polvo/workspaces";
import type { Logger } from "pino";

import type { ChangeProposalService } from "./change-proposals/index.js";
import type { createScorecard } from "./scorecard/index.js";
import type { QualityService } from "./quality/service.js";
import type { ApiConfig } from "./config.js";
import type { LogStore } from "./diagnostics/log-store.js";
import type { UpdateHistory } from "./diagnostics/update-history.js";
import type { PushNotifier } from "./push/index.js";
import type { SandcrabRuns } from "./sandcrab.js";
import type { UpdateDeps } from "./updates.js";

export type Assist = ReturnType<typeof createAssist>;

export interface ApiDeps {
  /** Agent-proposed changes to skills, prompts and automations, decided by the space owner. */
  changeProposals: ChangeProposalService;
  config: ApiConfig;
  /** pino, built with `createApiLogger` so every line goes through the redactor. */
  log: Logger;
  logStore?: LogStore;
  updateHistory?: UpdateHistory;
  /** Loaded (`kernel.load`), with the engine's and automations' host contributions. */
  kernel: Kernel;
  /** Provided and started (`engine.provide()`, `await engine.start()`). */
  engine: Engine;
  /** The same store the engine and the kernel's `secrets` use. */
  credentials: CredentialStore;
  /** Started after the kernel and engine; `bundleDeps` wired to `market.bundleDeps` (see `createMarket`). */
  automations: Automations;
  pages: {
    service: PagesService;
    /** The binding of an approval, to finish an owner publish after it was approved. */
    approvalBinding?: (space: SpaceRef, approvalId: string) => Promise<unknown>;
    /**
     * For the sign-in hand-off (`GET /api/pages/open/…`): the pages listener's live-link key and
     * its public address. Absent (hand-built test deps): that route answers 404.
     */
    live?: { secret: Buffer; baseUrl: string };
  };
  /** `@polvo/bundles`'s `catalog`. */
  catalog: Catalog;
  /** `createAssist(routerConfigFromEnv(env))`. Without a key it answers `unavailable`. */
  assist: Assist;
  /** Masks secrets in what the API logs or echoes. */
  redactor: Redactor;
  quality?: QualityService;
  scorecard?: ReturnType<typeof createScorecard>;
  /**
   * The engine's `@polvo/workspaces`, for deleting a space: in users isolation its folders are
   * removed as its run user (`removeDirectory`). Absent (tests): the host removes alone.
   */
  workspaces?: Pick<Workspaces, "removeDirectory">;
  /**
   * Opens and closes one space in every package, in order. The API calls `open` after it creates
   * a space (setup, `POST /spaces`); `assemble` calls it for each existing space at boot.
   */
  spaces: {
    open(space: SpaceRef): Promise<void>;
    close(spaceId: string): Promise<void>;
    /**
     * Spaces that failed to open at boot (H-03): the rest of the app runs, and each is retried on
     * its next request. Absent in hosts that never keep a space degraded (tests).
     */
    degraded?(): { spaceId: string; error: string; since: string }[];
  };
  /**
   * What harness CLIs this host has, for the setup screen. There may be no space yet, so this is
   * not `kernel.health` (which needs an open space). `recheck` skips any cached answer.
   */
  harnessProbe(opts: { recheck: boolean }): Promise<HarnessCheck[]>;
  /**
   * The boot self-test of the walls (design 9.3), already run once by `compose`. Read by
   * `GET /api/instance/isolation` and `polvo verify`. Absent (tests): reported as not run.
   */
  isolation?: IsolationSelfTest;
  /**
   * `POLVO_ISOLATION=sandcrab`: the Sandcrab server harness runs start in, for its status on
   * `GET /api/instance/isolation` and in `polvo verify`. Null or absent with `users` or `none`.
   */
  sandcrab?: SandcrabRuns | null;
  /**
   * Installs the harness plugins' pinned CLIs in the workspace container (`managed`); elsewhere it
   * only reports that the owner installs them. Absent (hand-built test deps): the install routes
   * answer 404.
   */
  harnessInstaller?: HarnessInstaller;
  /**
   * "Log in with your Claude account": runs the CLI's sign-in on the server as the reserved
   * sign-in uid (the workspace container). Elsewhere it reports why not. Absent (hand-built test
   * deps): the sign-in routes answer 404.
   */
  harnessLogin?: HarnessLogin;
  /**
   * Each sign-in recipe's secret slot, by plugin id: where the token is stored. Null: the sign-in
   * keeps a login file in the space's state folder instead (Codex, Antigravity).
   */
  harnessLoginSlots?: Record<string, string | null>;
  /**
   * Where `/api/instance/update` looks (src/updates.ts). Absent (production): the global fetch, the
   * clock, `STATUS_DIR` and `<dataDir>/ops/upgrade`. Tests point each at a stub or a temp folder.
   */
  updates?: Partial<UpdateDeps>;
  /** The app version, for `GET /about` and `GET /health`. */
  version: string;
  /** Where the server runs, in plain words, for Settings › About. Default "This computer". */
  hostLabel?: string;
  /**
   * Web Push (`src/push`): listens to the kernel's events and sends to the owner's devices.
   * Absent (hosts that never send, some tests): `/api/push` says push is off.
   */
  push?: PushNotifier;
}
