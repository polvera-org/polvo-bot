// Claude Code with the `acp` transport (design §9): one harness, id `claude`, that sends a run to
// the ACP adapter, except untrusted and fork runs, which stay on the `cli` harness whose guarantees
// are proven there. A computer run goes to the adapter: the base checks its binaries and env
// (`@polvo/acp` computer.ts), and its rules are the `cli` transport's (`claudeRules`). Billing, models and the proxy grant are the `cli` harness's (one
// credential record for both). The `approvals` setting is exposed for the engine's autonomy gate:
// for Claude, `auto` only feeds that gate; the host allows unasked only for a gate-approved run
// (`req.autonomy`), and the deny rules stay on either way. Never a bypass flag on this transport.
import { realpath, rm } from "node:fs/promises";

import { errorMessage } from "@polvo/base";
import { createAcpHarness, type AcpAuthLender } from "@polvo/acp";
import type {
  ApprovalMode,
  Harness,
  HarnessHealth,
  Logger,
  RunHandle,
  RunPermissionsService,
  RunRequest,
  SpaceRef,
} from "@polvo/kernel";
import { failedHandle } from "@polvo/kernel/harness";

import type { AuthLender, ClaudeAuth } from "./auth.js";
import { writeSkillsPluginFolder } from "./files.js";
import {
  API_KEY_NOT_SUBSCRIPTION,
  observeCredential,
  uncappedOnApiKey,
  withoutCredentials,
  withoutForbidden,
  type ClaudeCredential,
} from "./harness.js";
import {
  acpSkillsDir,
  claudeAcpProfile,
  CLAUDE_CLI_BIN,
  toAcpAuth,
  type ClaudeAcpProfileOptions,
} from "./acp.js";
import { acpCliTooOld, belowAcpMinCli } from "./pin.js";

export type ClaudeTransport = "cli" | "acp";

export interface ClaudeAcpHarnessOptions {
  /** The `cli` harness (`createClaudeHarness`): untrusted and fork runs, billing, models. */
  cli: Harness;
  /** The credential record the `cli` harness was given. */
  credential: ClaudeCredential;
  auth?: AuthLender;
  /** `claude-acp` (the adapter's entry), `claude` (polvo's pinned CLI), `node`: absolute paths. */
  bins: Record<string, string>;
  approvals: ApprovalMode;
  permissions?: RunPermissionsService | null;
  space?: SpaceRef;
  log: Logger;
  profile: ClaudeAcpProfileOptions;
  /** How long the adapter may stay after the result. Default: the base's. */
  settleMs?: number;
  /** Where a computer run's pinned artifacts must lie. Default: the base's; tests only. */
  harnessRoot?: string;
}

const refused = (message: string): RunHandle => failedHandle(message, undefined, { retry: false });

/** Runs that stay on `cli` (design §9): untrusted runs (file tools only) and forks. */
export const staysOnCli = (req: RunRequest): boolean => req.profile === "untrusted" || req.fork === true;

/** The run's env as the adapter gets it: never IS_SANDBOX; through the proxy, no credential. */
function forAcp(req: RunRequest): RunRequest {
  const env = withoutForbidden(req.modelProxy ? withoutCredentials(req.env) : req.env);
  return { ...req, env };
}

/**
 * `handle` whose `exit` resolves only after `cleanup` ran. A cleanup that fails is logged, never
 * turned into the run's result: the run ended as it ended.
 */
export function afterExit(handle: RunHandle, cleanup: () => Promise<void>, log: Logger): RunHandle {
  const exit = handle.exit.then(async (x) => {
    await cleanup().catch((err: unknown) =>
      log.warn({ err }, "claude: the run's skills folder could not be removed"),
    );
    return x;
  });
  return { ...handle, exit };
}

/** The file a CLI path resolves to (an update swaps `current`); null when it cannot be read. */
const fileOf = (bin: string | undefined): Promise<string | null> =>
  bin
    ? realpath(bin).catch(() => {
        // ignore: an unreadable path is never "too old"; the run or check reports it as missing
        return null;
      })
    : Promise.resolve(null);

/**
 * Health on `acp`: the adapter must start and speak polvo's ACP version, and the sign-in is what
 * the `cli` check says (a token polvo holds, or the CLI's own login). Never "signed in" from the
 * adapter's session/new: it passes with no login at all, only the first prompt fails (spike 3, K1).
 */
async function probeBoth(
  acp: Harness,
  cli: Harness,
  bins: Record<string, string>,
  p: Parameters<Harness["probe"]>[0],
  tooOld: Map<string, string>,
): Promise<HarnessHealth> {
  const adapter = await acp.probe(p);
  if (adapter.status !== "ok") return adapter;
  const own = bins[CLAUDE_CLI_BIN];
  const signIn = await cli.probe({ ...p, ...(own ? { binary: own } : {}) });
  // A CLI older than the adapter's floor: said plainly, and remembered by the file it resolves
  // to, so `acp` runs on it are refused at once (an update swaps the file, which clears it).
  const at = await fileOf(own);
  if (at) tooOld.delete(at);
  if (signIn.version && belowAcpMinCli(signIn.version)) {
    if (at) tooOld.set(at, signIn.version);
    return { status: "unavailable", version: signIn.version, message: acpCliTooOld(signIn.version) };
  }
  if (signIn.status !== "ok") return signIn;
  const named = adapter.version ? `ACP adapter ${adapter.version}` : "ACP adapter";
  return { ...signIn, message: `${signIn.message} Through the ${named}.` };
}

export function createClaudeAcpHarness(o: ClaudeAcpHarnessOptions): Harness {
  const { cli, credential } = o;
  const lend = o.auth;
  /** CLI files the last check found too old for the adapter, with their version. */
  const tooOld = new Map<string, string>();
  const cliTooOld = async (): Promise<string | null> => {
    const at = tooOld.size ? await fileOf(o.bins[CLAUDE_CLI_BIN]) : null;
    const v = at ? tooOld.get(at) : undefined;
    return v ? acpCliTooOld(v) : null;
  };
  // The stored sign-in, lent to the adapter's spawn; what it is feeds the `cli` billing record.
  const acpLend: AcpAuthLender | null = lend
    ? (fn) =>
        lend((auth) => {
          observeCredential(credential, auth);
          return fn(toAcpAuth(auth));
        })
    : null;
  const acp = createAcpHarness(claudeAcpProfile(o.profile), {
    bins: o.bins,
    ...(acpLend ? { auth: acpLend } : {}),
    approvals: o.approvals,
    permissions: o.permissions ?? null,
    ...(o.space ? { space: o.space } : {}),
    log: o.log,
    ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
    ...(o.harnessRoot !== undefined ? { harnessRoot: o.harnessRoot } : {}),
  });

  /** As on `cli`: an uncapped (subscription) run on an API key is refused, and marked metered. */
  async function uncapped(req: RunRequest): Promise<boolean> {
    const none: ClaudeAuth = { kind: "none" };
    if (req.modelProxy || !lend) return uncappedOnApiKey(req, none, credential);
    return lend((auth) => Promise.resolve(uncappedOnApiKey(req, auth, credential)));
  }

  async function run(req: RunRequest, mode: "start" | "resume"): Promise<RunHandle> {
    const old = await cliTooOld();
    if (old) return refused(old);
    try {
      if (await uncapped(req)) return refused(API_KEY_NOT_SUBSCRIPTION);
    } catch (err) {
      return failedHandle(`claude: could not read the sign-in (${errorMessage(err)})`);
    }
    const r = forAcp(req);
    // In the space's state folder (shared by its runs), not the runDir: removed when the run ends,
    // whichever way it ends, never left for the engine's runDir cleanup.
    const skills = acpSkillsDir(r);
    const cleanup = () => (skills ? rm(skills, { recursive: true, force: true }) : Promise.resolve());
    try {
      if (skills) await writeSkillsPluginFolder(skills, r);
    } catch (err) {
      await cleanup();
      return refused(`claude: could not prepare the run (${errorMessage(err)})`);
    }
    let handle: RunHandle;
    try {
      handle = await (mode === "start" ? acp.start(r) : acp.resume(r));
    } catch (err) {
      await cleanup();
      throw err;
    }
    return skills ? afterExit(handle, cleanup, o.log) : handle;
  }

  return {
    id: cli.id,
    name: cli.name,
    // The `cli` capabilities (untrusted, fork and autonomy are served), with host-answered prompts.
    // `permissionPrompt` stays the cli's, but per run only the runs that stay on `cli` get the
    // MCP `permission` tool, exactly when `cli` passes `--permission-prompt-tool` (review M2). A
    // computer run is served over ACP: never offered it.
    capabilities: { ...cli.capabilities, hostPrompts: true },
    permissionToolFor: (req) => staysOnCli(req) && cli.capabilities.permissionPrompt === true,
    modelHosts: cli.modelHosts,
    // Getters: the credential and the settings change without the plugin restarting.
    get billing() {
      return cli.billing;
    },
    get approvals() {
      return o.approvals;
    },
    models: () => cli.models(),
    probe: (p) => probeBoth(acp, cli, o.bins, p, tooOld),
    prepare: (req) => (staysOnCli(req) ? cli.prepare(req) : acp.prepare(forAcp(req))),
    start: (req) => (staysOnCli(req) ? cli.start(req) : run(req, "start")),
    resume: (req) => (staysOnCli(req) ? cli.resume(req) : run(req, "resume")),
    ...(cli.withUpstreamAuth ? { withUpstreamAuth: cli.withUpstreamAuth.bind(cli) } : {}),
  };
}
