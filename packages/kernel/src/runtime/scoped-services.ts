// The services a plugin's space scope sees (design §5.2, K7, H-05). Advisory least privilege: a
// plugin runs in the host process, so this stops mistakes and makes misuse visible, it is not a
// sandbox.
//
// - `get`/`maybe` of a key the manifest does not declare in `uses.services` → one audit row
//   `plugin.undeclared_service` per (scope, key), and the real service is still returned; with
//   `strict` it throws `undeclared_service` instead.
// - Space-bound services check that a `SpaceRef` first argument is the scope's own space, else
//   `foreign_space`. `managed-workspaces`, `bundled-agents` and `sandbox` also check that
//   `pluginId` is the plugin's own; `bundled-agents` also takes the core catalog's (`bundles`),
//   whose agents any plugin may run (GitHub runs Vero and Ayan).
// - `approvals` has `request`, `get` and `wait`: no `decide`.
// - `tools.invoke` refuses `plugin_slots` and any origin that is not an automation's.
// - `tools.invokeForCall` (a voice call's talker, voice calls plan §5) runs only a tool whose
//   effect, read here from the space's registry and never from the caller, is `read`: `write`
//   and `outward` are refused with `effect_refused`. The host resolves the grants and the origin.
// - No `provide`: process-wide services belong in `load`.
import { isRecord } from "@polvo/base";
import { KernelError } from "../errors.js";
import type { ServiceKey, Services, SpaceRef } from "../kernel.js";
import type { ScopedServices } from "../plugin.js";
import type { ToolEffect } from "../points/tool.js";
import { Audit, type ApprovalService, type ToolInvoker } from "../services.js";
import type { Logger } from "../types.js";

/** Service ids whose methods take the caller's `SpaceRef` first. */
export const SPACE_BOUND_SERVICES = [
  "runs",
  "tools",
  "approvals",
  "sessions",
  "budget",
  "channel-intake",
  "audit",
  "managed-workspaces",
  "sandbox",
  "bundled-agents",
  "fast-model",
  "agent-files",
] as const;

/** The methods of space-bound services that answer synchronously. Every other one returns a promise. */
const SYNC_METHODS = new Set(["listen", "available", "stream"]);

/** Services whose second argument names a plugin, which must be the caller. */
const OWN_PLUGIN_SERVICES = new Set(["managed-workspaces", "bundled-agents", "sandbox"]);

/** The core catalog's plugin id: its agents are shared, so `bundled-agents.ensure` may name it. */
const CORE_CATALOG = "bundles";

export interface ScopedServicesOptions {
  space: SpaceRef;
  pluginId: string;
  /** `manifest.uses.services`; undefined: nothing declared. */
  declared: readonly string[] | undefined;
  strict: boolean;
  log: Logger;
  /** The effect of the tool registered under `name` in this space now; undefined: none. */
  toolEffect: (name: string) => ToolEffect | undefined;
}

export function scopedServices(services: Services, o: ScopedServicesOptions): ScopedServices {
  const declared = new Set(o.declared ?? []);
  const reported = new Set<string>();
  const wrapped = new Map<string, unknown>();
  const bound = new Set<string>(SPACE_BOUND_SERVICES);

  function checkSpace(serviceId: string, method: string, args: unknown[]) {
    const first = args[0];
    if (isRecord(first) && "id" in first && first.id !== o.space.id)
      throw new KernelError(
        "foreign_space",
        `plugin "${o.pluginId}" called ${serviceId}.${method} with another space; a plugin acts in its own space only`,
      );
    if (OWN_PLUGIN_SERVICES.has(serviceId)) {
      const q = args[1];
      const shared = serviceId === "bundled-agents" && isRecord(q) && q.pluginId === CORE_CATALOG;
      if (isRecord(q) && "pluginId" in q && q.pluginId !== o.pluginId && !shared)
        throw new KernelError(
          "foreign_space",
          `plugin "${o.pluginId}" called ${serviceId}.${method} for plugin "${String(q.pluginId)}"`,
        );
    }
  }

  /** Every function property, bound to the space check. */
  function bindToSpace<T>(serviceId: string, impl: T): T {
    if (!isRecord(impl)) return impl;
    const out: Record<string, unknown> = {};
    for (const name of allKeys(impl)) {
      const value = impl[name];
      out[name] =
        typeof value === "function"
          ? (...args: unknown[]) => {
              try {
                checkSpace(serviceId, name, args);
              } catch (err) {
                // The async methods reject like the service would; the few sync ones throw.
                if (SYNC_METHODS.has(name)) throw err;
                return Promise.reject(err instanceof Error ? err : new Error(String(err)));
              }
              return (value as (...a: unknown[]) => unknown).apply(impl, args);
            }
          : value;
    }
    return out as T;
  }

  function wrap<T>(key: ServiceKey<T>, impl: T): T {
    if (!bound.has(key.id)) return impl;
    if (key.id === "approvals") {
      const a = bindToSpace(key.id, impl as unknown as ApprovalService);
      const limited: Omit<ApprovalService, "decide"> = {
        request: (...args) => a.request(...args),
        get: (...args) => a.get(...args),
        wait: (...args) => a.wait(...args),
      };
      return limited as unknown as T;
    }
    if (key.id === "tools") {
      const t = bindToSpace(key.id, impl as unknown as ToolInvoker);
      const limited: ToolInvoker = {
        invoke(space, call) {
          if (call?.grants?.credentials === "plugin_slots")
            return Promise.reject(
              new KernelError(
                "foreign_space",
                `plugin "${o.pluginId}" may not invoke tools with plugin_slots; only the host's automation runner may`,
              ),
            );
          if (call?.origin?.kind !== "automation")
            return Promise.reject(
              new KernelError(
                "foreign_space",
                `plugin "${o.pluginId}" may invoke tools only for an automation (origin kind "automation")`,
              ),
            );
          return t.invoke(space, call);
        },
        readToolsFor: (space, agentId) => t.readToolsFor(space, agentId),
        invokeForCall(space, call) {
          const effect = typeof call?.tool === "string" ? o.toolEffect(call.tool) : undefined;
          // No such tool: the host answers `unavailable`, as for any call.
          if (effect !== undefined && effect !== "read")
            return Promise.reject(
              new KernelError(
                "effect_refused",
                `plugin "${o.pluginId}" may run only read tools for a call; "${call.tool}" has effect "${effect}"`,
                { details: { tool: call.tool, effect } },
              ),
            );
          return t.invokeForCall(space, call);
        },
      };
      return limited as unknown as T;
    }
    return bindToSpace(key.id, impl);
  }

  function noteUse(id: string) {
    if (declared.has(id)) return;
    if (o.strict)
      throw new KernelError(
        "undeclared_service",
        `plugin "${o.pluginId}" uses the service "${id}" without declaring it in manifest.uses.services`,
      );
    if (reported.has(id)) return;
    reported.add(id);
    o.log.warn({ pluginId: o.pluginId, spaceId: o.space.id, service: id }, "plugin used an undeclared service");
    const audit = services.maybe(Audit);
    if (audit)
      void audit
        .write(o.space, {
          actor: { kind: "system" },
          action: "plugin.undeclared_service",
          target: o.pluginId,
          detail: { service: id },
        })
        .catch((err: unknown) => o.log.warn({ pluginId: o.pluginId, err }, "audit write failed"));
  }

  const lookup = <T>(key: ServiceKey<T>, impl: T | undefined): T | undefined => {
    if (impl === undefined) return undefined;
    let w = wrapped.get(key.id) as T | undefined;
    if (w === undefined || wrapped.get(`${key.id}\u0000raw`) !== impl) {
      w = wrap(key, impl);
      wrapped.set(key.id, w);
      wrapped.set(`${key.id}\u0000raw`, impl);
    }
    return w;
  };

  return {
    get<T>(key: ServiceKey<T>): T {
      noteUse(key.id);
      return lookup(key, services.get(key))!;
    },
    maybe<T>(key: ServiceKey<T>): T | undefined {
      noteUse(key.id);
      return lookup(key, services.maybe(key));
    },
  };
}

/** Own and prototype method names (class instances keep methods on the prototype). */
function allKeys(o: object): string[] {
  const keys = new Set<string>();
  let p: object | null = o;
  while (p && p !== Object.prototype) {
    for (const k of Object.getOwnPropertyNames(p)) if (k !== "constructor") keys.add(k);
    p = Object.getPrototypeOf(p) as object | null;
  }
  return [...keys];
}
