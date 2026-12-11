// A run's credential proxy grants (#394, docs/security.md "The credential proxy"): the OpenRouter
// and OpenAI keys granted to the agent reach the run as a base URL on the model proxy's loopback
// listener and a per-run `polvo-cred-` token, never as the key. One key per provider, the newest.
//
// Only keys named in the run's own grant (`scope.grants.credentials`, which a helper or a child
// already has narrowed, DEL-4); never "plugin_slots", never a key nobody granted. A provider whose
// variables the harness keeps for itself (`Harness.reservedEnv`) or that the run's env already
// sets is left out, of the env and of the prompt. Without a listening proxy there is nothing:
// never the key instead.
//
// Spend goes to the run's meter and the run's row as tool cost (`addTool`, `addRunToolCost`); an
// answer whose cost could not be read is said in the chat once per key, and stops that key for the
// rest of the run when the run or the key has a finite cap (it can no longer be kept through it).
// With no cap at all there is nothing to keep: the key goes on, within its request caps. The first
// use of a key per host is one `credential.proxy_use` audit row. `revoke` stops the tokens at once;
// `settled` waits for the answers still read for their cost (at most the proxy's grace).
import { addRunToolCost } from "@polvo/db";
import {
  CREDENTIAL_PROXY_DEFAULTS,
  CREDENTIAL_PROXY_PROVIDERS,
  CREDENTIAL_PROXY_SPECS,
  isRecord,
  matchCredentialProxyProvider,
  primaryConcreteHost,
  type CredentialProxyProvider,
} from "@polvo/base";
import type { Grants, Logger, SpaceRef } from "@polvo/kernel";

import type { EngineAudit } from "../audit/index.js";
import type { MeterState } from "../budget/index.js";
import type { CredentialProxyGrant, IssuedCredentialGrant } from "../egress/index.js";
import type { CredentialStore } from "../secrets/index.js";

/** The audit action of a key's first use per run and host. */
export const CREDENTIAL_PROXY_AUDIT_ACTION = "credential.proxy_use";
/** A key's name in the prompt: one line, at most this long. */
export const PROXIED_LABEL_MAX = 80;

/** One key a run may use through the proxy, as its prompt names it. */
export interface ProxiedKey {
  provider: CredentialProxyProvider;
  /** One line, redacted, clipped to `PROXIED_LABEL_MAX`. */
  label: string;
  hosts: string[];
}

export interface RunCredentialProxy {
  /** The variables for the run's env (`buildHarnessEnv` extra). Empty without a grant. */
  env: Record<string, string>;
  keys: ProxiedKey[];
  /** The proxy's `http://127.0.0.1:<port>` when at least one grant was issued, else null. */
  url: string | null;
  /** Every grant's token stops working now. */
  revoke(): void;
  /** Resolves once no answer of these grants is still being read. */
  settled(): Promise<void>;
}

export const NO_CREDENTIAL_PROXY: RunCredentialProxy = Object.freeze({
  env: {},
  keys: [],
  url: null,
  revoke: () => {},
  settled: () => Promise.resolve(),
});

/** The engine's model proxy, as far as credential grants go (`RunnerDeps.modelProxy`). */
export interface CredentialProxyPort {
  credentialProxyAvailable(): boolean;
  url(): string;
  grantCredential(grant: CredentialProxyGrant): IssuedCredentialGrant;
}

export interface RunCredentialsInput {
  proxy: CredentialProxyPort | undefined;
  credentials: Pick<CredentialStore, "list" | "withProxyAuth">;
  audit: Pick<EngineAudit, "record">;
  redact: (text: string) => string;
  log: Logger;
  space: SpaceRef;
  runId: string;
  agentId: string;
  /** The run's own grant (`scope.grants.credentials`). */
  granted: Grants["credentials"];
  /** Env names the run may not get: the harness's `reservedEnv` and what its env already sets. */
  reserved: readonly string[];
  meter: { addTool(microusd: number): MeterState; state(): MeterState };
  /** A line for the run's chat (an answer whose cost could not be read). */
  notice: (message: string) => void;
}

/** The variables of a provider, base URLs first. */
const varsOf = (provider: CredentialProxyProvider): string[] => {
  const spec = CREDENTIAL_PROXY_SPECS[provider];
  return [...spec.baseUrlVars, spec.apiKeyVar];
};

/** A key's name for the prompt: whitespace flattened, redacted, clipped. */
const labelOf = (raw: string, redact: (t: string) => string): string => {
  const flat = redact(raw.replace(/\s+/g, " ").trim());
  return flat.length > PROXIED_LABEL_MAX ? `${flat.slice(0, PROXIED_LABEL_MAX - 1)}…` : flat;
};

type Limits = Pick<
  CredentialProxyGrant,
  "allowedRoutes" | "maxRequestsPerRun" | "maxRequestsPerMinute" | "maxRunSpendMicrousd"
>;

const intWithin = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;

/**
 * A key's `config.proxy` (the Keys & logins screen's Domains & limits; the API checks it on write)
 * as grant limits. Null when it is there but not a shape the API writes: the key is then left out
 * (fail closed), never used with defaults it did not ask for.
 */
export function proxyLimitsOf(config: unknown): Limits | null {
  const raw = isRecord(config) ? config.proxy : undefined;
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) return null;
  const d = CREDENTIAL_PROXY_DEFAULTS;
  const out: Limits = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "allowedRoutes") {
      if (!Array.isArray(v) || v.length === 0 || !v.every((r) => typeof r === "string")) return null;
      out.allowedRoutes = [...v];
    } else if (k === "maxRequestsPerRun") {
      if (!intWithin(v, d.maxRequestsPerRunCeiling)) return null;
      out.maxRequestsPerRun = v;
    } else if (k === "maxRequestsPerMinute") {
      if (!intWithin(v, d.maxRequestsPerMinuteCeiling)) return null;
      out.maxRequestsPerMinute = v;
    } else if (k === "maxRunSpendMicrousd") {
      if (v !== null && !intWithin(v, d.maxRunSpendMicrousdCeiling)) return null;
      out.maxRunSpendMicrousd = v;
    } else return null;
  }
  return out;
}

/** Issues the run's grants. Never throws: a key that cannot be granted is logged and left out. */
export async function grantRunCredentials(o: RunCredentialsInput): Promise<RunCredentialProxy> {
  const { proxy, runId } = o;
  const log = o.log.child({ spaceId: o.space.id });
  // "plugin_slots" is a plugin's own keys, never one an agent uses by itself.
  if (!Array.isArray(o.granted) || o.granted.length === 0) return NO_CREDENTIAL_PROXY;
  // Fail closed: no proxy, no key (never the key itself in the env).
  if (!proxy?.credentialProxyAvailable()) {
    log.warn({ runId }, "the credential proxy is not running: the run gets none of its granted keys");
    return NO_CREDENTIAL_PROXY;
  }
  const granted = new Set(o.granted);
  const metas = await o.credentials.list(o.space).catch((err: unknown) => {
    log.warn({ runId, err }, "could not list the space's keys: the run gets none of its granted keys");
    return [];
  });
  // One key per provider: the newest.
  const chosen = new Map<CredentialProxyProvider, (typeof metas)[number]>();
  for (const meta of metas) {
    if (!granted.has(meta.id)) continue;
    const provider = matchCredentialProxyProvider(meta);
    if (!provider) continue;
    const had = chosen.get(provider);
    if (!had || meta.updatedAt.getTime() > had.updatedAt.getTime()) {
      if (had) log.warn({ runId, provider, skipped: had.id }, "two granted keys of one provider: the run gets the newest");
      chosen.set(provider, meta);
    } else log.warn({ runId, provider, skipped: meta.id }, "two granted keys of one provider: the run gets the newest");
  }

  const reserved = new Set(o.reserved);
  const issued: IssuedCredentialGrant[] = [];
  const env: Record<string, string> = {};
  const keys: ProxiedKey[] = [];
  // In the provider table's order, whatever order the store lists keys in: the same prompt bytes.
  for (const provider of CREDENTIAL_PROXY_PROVIDERS) {
    const meta = chosen.get(provider);
    if (!meta) continue;
    const vars = varsOf(provider);
    if (vars.some((v) => reserved.has(v))) {
      log.info({ runId, provider, credentialId: meta.id }, "the harness keeps this key's variables: not offered to the run");
      continue;
    }
    const limits = proxyLimitsOf(meta.config);
    if (!limits) {
      log.warn({ runId, credentialId: meta.id }, "a granted key's proxy settings are not valid: not offered to the run");
      continue;
    }
    const hosts = meta.allowedHosts ?? [];
    const label = labelOf(meta.label, o.redact);
    const audited = new Set<string>();
    let unknownSaid = false;
    // A cap the run's spend must be kept under: the run's own (infinite on a subscription
    // harness) or the key's. Without one an unknown cost has nothing to break.
    const keyCapped = typeof limits.maxRunSpendMicrousd === "number";
    const capKept = () => keyCapped || Number.isFinite(o.meter.state().capMicrousd);
    let grant: IssuedCredentialGrant;
    try {
      grant = proxy.grantCredential({
        runId,
        credentialId: meta.id,
        provider,
        primaryHost: primaryConcreteHost(hosts) ?? "",
        allowedHosts: hosts,
        ...limits,
        withAuth: (host, fn) => o.credentials.withProxyAuth(o.space, meta.id, host, fn),
        onUse: (host) => {
          if (audited.has(host)) return;
          audited.add(host);
          void o.audit.record(o.space, {
            actor: { kind: "agent", ref: o.agentId },
            action: CREDENTIAL_PROXY_AUDIT_ACTION,
            target: meta.id,
            detail: { runId, host },
          });
        },
        onUsage: (u) => {
          if (u.costMicrousd === null) {
            if (unknownSaid) return;
            unknownSaid = true;
            o.notice(
              `The cost of an answer through ${label} could not be read, so this run's spend may be higher than shown. ` +
                (capKept()
                  ? `${label} is stopped for the rest of this run.`
                  : `This run and ${label} have no spend cap, so ${label} goes on, within its request limits.`),
            );
            return;
          }
          if (u.costMicrousd <= 0) return;
          o.meter.addTool(u.costMicrousd);
          void addRunToolCost(o.space, runId, u.costMicrousd).catch((err: unknown) =>
            log.error({ runId, err }, "could not record a proxied key's cost"),
          );
        },
        // Once a cost is unknown a finite cap can no longer be kept through this key: it stops (the
        // proxy also stops a key with its own cap by itself). With no cap, only the request caps.
        isBudgetCapped: () => o.meter.state().capped || (unknownSaid && capKept()),
      });
    } catch (err) {
      log.warn({ runId, credentialId: meta.id, err }, "a granted key could not be offered through the proxy");
      continue;
    }
    issued.push(grant);
    const spec = CREDENTIAL_PROXY_SPECS[provider];
    for (const v of spec.baseUrlVars) env[v] = grant.baseUrl;
    env[spec.apiKeyVar] = grant.token;
    keys.push({ provider, label, hosts: [...hosts] });
  }
  if (issued.length === 0) return NO_CREDENTIAL_PROXY;
  return {
    env,
    keys,
    url: proxy.url(),
    revoke: () => {
      for (const g of issued) g.revoke();
    },
    settled: async () => {
      await Promise.all(issued.map((g) => g.settled()));
    },
  };
}
