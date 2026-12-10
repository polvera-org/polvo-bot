// `createAcpHarness(profile, options)`: one ACP agent behind harness contract v2. The profile says
// what differs per agent; this file is the same for all of them. A stored secret is lent for the
// length of one call and the child is spawned inside that call, as in the Claude adapter, so the
// handle that comes back holds no credential.
import { errorMessage } from "@polvo/base";
import type { Harness, HarnessBilling, RunHandle, RunRequest, UpstreamAuth } from "@polvo/kernel";
import { failedHandle } from "@polvo/kernel/harness";

import { acpComputerRun, noComputer } from "./computer.js";
import { AcpError } from "./errors.js";
import { launchAcp, prepareAcpRun, probeAcp } from "./local.js";
import type { AcpAuth, AcpPluginOptions, AcpProfile } from "./profile.js";
import { createAcpDriver } from "./session.js";

/** A refusal before anything started: a fresh attempt would meet it again. */
const refused = (message: string): RunHandle => failedHandle(message, undefined, { retry: false });

/** Subscription only while the sign-in is known not to be billed per token. */
export function acpBilling(declared: HarnessBilling | undefined, metered: boolean | null): HarnessBilling {
  if (!declared) return { mode: "metered" };
  if (declared.mode === "subscription" && metered !== false) return { ...declared, mode: "metered" };
  return declared;
}

/**
 * The harness, with a way to learn what the sign-in is before any run. The engine reads `billing`
 * when a run starts, before the run's own loan, so a plugin calls `readSignIn` when it is enabled
 * and at each health check; otherwise the first run after a restart bills as metered.
 */
export type AcpHarness = Harness & { readSignIn(): Promise<void> };

export function createAcpHarness(profile: AcpProfile, o: AcpPluginOptions): AcpHarness {
  // What the last lent sign-in was: null until one was seen. Without a lender, nothing is billed.
  let metered: boolean | null = o.auth ? null : false;
  // The kind of the last lent sign-in: null until one was seen.
  let kind: AcpAuth["kind"] | null = null;
  const observe = (auth: AcpAuth) => {
    kind = auth.kind;
    if (auth.kind !== "none") metered = profile.auth.metered(auth);
  };
  /** The sign-ins a run may work without asking on: the space's own login and a stored key. */
  const ownSignIn = (k: AcpAuth["kind"]) => k === "space" || k === "secret";
  const lend = <T>(fn: (auth: AcpAuth) => Promise<T>): Promise<T> =>
    o.auth ? o.auth(fn) : fn({ kind: "none" });
  /** A run through the model proxy carries no sign-in: the proxy adds it host-side. */
  const lendFor = <T>(req: RunRequest, fn: (auth: AcpAuth) => Promise<T>): Promise<T> =>
    req.modelProxy && profile.proxyEnv ? fn({ kind: "none" }) : lend(fn);

  /**
   * A run this agent must not take, before anything is spawned: a read run on an agent that writes
   * in its folder without asking (review H2), a computer run on one that cannot keep the
   * computer's guarantees (`profile.computer`), or one the profile refuses (`runRefusal`). A summary run with `permission: "edit"` (the
   * engine's guarded ask) is taken: the bridge refuses its every request, and the engine checks
   * the folder around it.
   */
  const refusal = (req: RunRequest): string | null => {
    if (profile.unaskedWrites && req.permission === "read") return profile.unaskedWrites.readOnly;
    if (acpComputerRun(req) && !profile.computer) return noComputer(profile.name);
    return profile.runRefusal?.(req) ?? null;
  };

  async function run(req: RunRequest, mode: "start" | "resume"): Promise<RunHandle> {
    if (mode === "resume" && !req.conversationId) return failedHandle("cannot resume: no conversation id");
    const no = refusal(req);
    if (no) return refused(no);
    // Which transport served a run: the Claude plugin serves some runs on its `cli` harness.
    o.log.info(
      { runId: req.runId, harness: profile.id, transport: "acp", computer: acpComputerRun(req), autonomy: req.autonomy === true },
      "harness run start",
    );
    const r: RunRequest = mode === "start" ? { ...req, conversationId: null } : req;
    try {
      return await lendFor(r, async (auth) => {
        observe(auth);
        // Gate-approved on its own sign-in, but lent another kind (a developer's login): not
        // the sign-in the agent's switch warns about.
        if (o.ownLoginAutonomy !== undefined && r.autonomy === true && !r.modelProxy && !ownSignIn(auth.kind))
          return refused(`${profile.name} works without asking only on this space's own sign-in or key, so this run was not started.`);
        let prepared: Awaited<ReturnType<typeof prepareAcpRun>>;
        try {
          prepared = await prepareAcpRun({ req: r, profile, options: o, auth });
        } catch (err) {
          return refused(`${profile.id}: could not prepare the run (${errorMessage(err)})`);
        }
        const driver = createAcpDriver({ req: prepared.req, profile, options: o, mode, auth: auth.kind });
        return launchAcp({ req: r, prepared: prepared.prepared, name: profile.id, driver, ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}), ...(profile.placement ? { placement: profile.placement } : {}) });
      });
    } catch (err) {
      return failedHandle(`${profile.id}: could not read the sign-in (${errorMessage(err)})`);
    }
  }

  /** Only the kind is noted inside the loan; a sign-in that cannot be read is unknown (metered). */
  const readSignIn = async (): Promise<void> => {
    if (!o.auth) return;
    try {
      await o.auth((auth) => {
        observe(auth);
        return Promise.resolve();
      });
    } catch (err) {
      o.log.warn({ err, harness: profile.id }, "the sign-in could not be read; its kind stays unknown");
      metered = null;
    }
  };

  const harness: AcpHarness = {
    id: profile.id,
    name: profile.name,
    // An agent that writes in its folder without asking says so: the engine then asks it only a
    // guarded summary run (`permission: "edit"`, every request refused), never a read run.
    capabilities: { ...profile.capabilities, ...(profile.unaskedWrites ? { unaskedWrites: true } : {}) },
    modelHosts: [...profile.modelHosts],
    ...(profile.reservedEnv ? { reservedEnv: [...profile.reservedEnv] } : {}),
    // Getters: the plugin's settings and the sign-in can change without the plugin restarting.
    get billing() {
      return acpBilling(o.billing, metered);
    },
    get approvals() {
      return o.approvals;
    },
    models: () => Promise.resolve(profile.models.map((m) => ({ ...m }))),
    probe: async (opts) => {
      try {
        return await lend((auth) => {
          observe(auth);
          return probeAcp({ profile, options: o, env: opts.env, auth, ...(opts.binary ? { binary: opts.binary } : {}) });
        });
      } catch (err) {
        return { status: "unavailable", message: `The ${profile.name} check failed (${errorMessage(err)}).` };
      }
    },
    // Returns the child env: with a stored secret that is the credential, and a guarded secret
    // store refuses it. The engine never calls this; start and resume spawn inside the loan.
    prepare: (req) => {
      const no = refusal(req);
      if (no) return Promise.reject(new AcpError("refused_run", no));
      return lendFor(req, async (auth) => (await prepareAcpRun({ req, profile, options: o, auth })).prepared);
    },
    start: (req) => run(req, "start"),
    resume: (req) => run(req, "resume"),
    readSignIn,
  };
  // Absent unless the plugin declares it. Before any sign-in was lent (null) it is the
  // plugin's: a developer's login exists only in development, where the gate always says no.
  if (o.ownLoginAutonomy !== undefined)
    Object.defineProperty(harness, "ownLoginAutonomy", {
      enumerable: true,
      get: () => o.ownLoginAutonomy === true && (kind === null || ownSignIn(kind)),
    });
  if (profile.upstreamAuth && o.auth) {
    const lender = o.auth;
    harness.withUpstreamAuth = <T>(fn: (auth: UpstreamAuth) => T | Promise<T>): Promise<T | null> =>
      lender(async (auth) => {
        observe(auth);
        const upstream = profile.upstreamAuth?.(auth) ?? null;
        return upstream ? await fn(upstream) : null;
      });
  }
  return harness;
}
