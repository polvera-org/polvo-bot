// Claude Code with the `acp` transport (design §9): one harness, id `claude`, that sends a run to
// the ACP adapter, except untrusted, fork and computer runs, which stay on the `cli` harness whose
// guarantees are proven there. Billing, models and the proxy grant are the `cli` harness's (one
// credential record for both). The `approvals` setting is exposed for the engine's autonomy gate:
// for Claude, `auto` only feeds that gate; the host allows unasked only for a gate-approved run
// (`req.autonomy`), and the deny rules stay on either way. Never a bypass flag on this transport.
import { rm } from "node:fs/promises";

import { errorMessage } from "@polvo/base";
import { createAcpHarness, type AcpAuthLender } from "@polvo/acp";
import type {
  ApprovalMode,
  Harness,
  Logger,
  RunHandle,
  RunRequest,
  SpaceRef,
} from "@polvo/kernel";
import { failedHandle, type RunPermissionsService } from "@polvo/kernel/harness";

import { computerRun } from "./args.js";
import type { AuthLender, ClaudeAuth } from "./auth.js";
import { writeSkillsPlugin } from "./files.js";
import {
  API_KEY_NOT_SUBSCRIPTION,
  observeCredential,
  uncappedOnApiKey,
  withoutCredentials,
  withoutForbidden,
  type ClaudeCredential,
} from "./harness.js";
import {
  acpHasSkills,
  acpSkillsDir,
  claudeAcpProfile,
  toAcpAuth,
  type ClaudeAcpProfileOptions,
} from "./acp.js";

export type ClaudeTransport = "cli" | "acp";

export interface ClaudeAcpHarnessOptions {
  /** The `cli` harness (`createClaudeHarness`): untrusted, fork and computer runs, billing, models. */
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
}

const refused = (message: string): RunHandle => failedHandle(message, undefined, { retry: false });

/** Runs that stay on `cli` in this PR (design §9; computer runs: their PATH and binary rules). */
export const staysOnCli = (req: RunRequest): boolean =>
  req.profile === "untrusted" || req.fork === true || computerRun(req);

/** The run's env as the adapter gets it: never IS_SANDBOX; through the proxy, no credential. */
function forAcp(req: RunRequest): RunRequest {
  const env = withoutForbidden(req.modelProxy ? withoutCredentials(req.env) : req.env);
  return { ...req, env };
}

/** `handle` whose `exit` resolves only after `cleanup` ran. */
function afterExit(handle: RunHandle, cleanup: () => Promise<void>): RunHandle {
  const exit = handle.exit.then(async (x) => {
    await cleanup();
    return x;
  });
  return { ...handle, exit };
}

export function createClaudeAcpHarness(o: ClaudeAcpHarnessOptions): Harness {
  const { cli, credential } = o;
  const lend = o.auth;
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
  });

  /** As on `cli`: an uncapped (subscription) run on an API key is refused, and marked metered. */
  async function uncapped(req: RunRequest): Promise<boolean> {
    const none: ClaudeAuth = { kind: "none" };
    if (req.modelProxy || !lend) return uncappedOnApiKey(req, none, credential);
    return lend((auth) => Promise.resolve(uncappedOnApiKey(req, auth, credential)));
  }

  async function run(req: RunRequest, mode: "start" | "resume"): Promise<RunHandle> {
    try {
      if (await uncapped(req)) return refused(API_KEY_NOT_SUBSCRIPTION);
    } catch (err) {
      return failedHandle(`claude: could not read the sign-in (${errorMessage(err)})`);
    }
    const r = forAcp(req);
    const skills = acpHasSkills(r) ? acpSkillsDir(r) : null;
    const cleanup = () => (skills ? rm(skills, { recursive: true, force: true }) : Promise.resolve());
    try {
      if (skills) await writeSkillsPlugin(skills, r.skills, r);
    } catch (err) {
      await cleanup();
      return refused(`claude: could not prepare the run (${errorMessage(err)})`);
    }
    const handle = await (mode === "start" ? acp.start(r) : acp.resume(r));
    return skills ? afterExit(handle, cleanup) : handle;
  }

  return {
    id: cli.id,
    name: cli.name,
    // The `cli` capabilities (untrusted, fork and autonomy are served), with host-answered prompts.
    capabilities: { ...cli.capabilities, permissionPrompt: true },
    modelHosts: cli.modelHosts,
    // Getters: the credential and the settings change without the plugin restarting.
    get billing() {
      return cli.billing;
    },
    get approvals() {
      return o.approvals;
    },
    models: () => cli.models(),
    probe: (p) => acp.probe(p),
    prepare: (req) => (staysOnCli(req) ? cli.prepare(req) : acp.prepare(forAcp(req))),
    start: (req) => (staysOnCli(req) ? cli.start(req) : run(req, "start")),
    resume: (req) => (staysOnCli(req) ? cli.resume(req) : run(req, "resume")),
    ...(cli.withUpstreamAuth ? { withUpstreamAuth: cli.withUpstreamAuth.bind(cli) } : {}),
  };
}
