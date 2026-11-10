import { ServiceMissing, ServiceTaken } from "../errors.js";
import type { Disposable, ServiceKey, Services } from "../kernel.js";

/** Services by key. One implementation per key; disposing the handle frees the key. */
export function createServices(): Services {
  const impls = new Map<string, unknown>();
  return {
    provide<T>(key: ServiceKey<T>, impl: T): Disposable {
      if (impls.has(key.id)) throw new ServiceTaken(key.id);
      impls.set(key.id, impl);
      return {
        dispose() {
          if (impls.get(key.id) === impl) impls.delete(key.id);
        },
      };
    },
    get<T>(key: ServiceKey<T>): T {
      if (!impls.has(key.id)) throw new ServiceMissing(key.id);
      return impls.get(key.id) as T;
    },
    maybe<T>(key: ServiceKey<T>): T | undefined {
      return impls.get(key.id) as T | undefined;
    },
  };
}

/** The same services, with every `provide` also reported to `track` so a scope can undo it. */
export function trackedServices(services: Services, track: (d: Disposable) => void): Services {
  return {
    provide(key, impl) {
      const d = services.provide(key, impl);
      track(d);
      return d;
    },
    get: (key) => services.get(key),
    maybe: (key) => services.maybe(key),
  };
}
