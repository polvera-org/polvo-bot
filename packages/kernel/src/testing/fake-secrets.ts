import type { PluginSecrets, SecretValue } from "../points/secrets.js";

export interface FakeSecrets extends PluginSecrets {
  set(slot: string, value: SecretValue | string): void;
  delete(slot: string): void;
  /** Slots read through `use`, in order. */
  used: string[];
}

/** In-memory plugin secrets. A plain string is stored as an `api_key`. */
export function createFakeSecrets(initial: Record<string, SecretValue | string> = {}): FakeSecrets {
  const values = new Map<string, SecretValue>();
  const used: string[] = [];
  const set = (slot: string, value: SecretValue | string) =>
    void values.set(slot, typeof value === "string" ? { type: "api_key", value } : value);
  for (const [slot, value] of Object.entries(initial)) set(slot, value);
  return {
    used,
    set,
    delete: (slot) => void values.delete(slot),
    has: (slot) => Promise.resolve(values.has(slot)),
    use(slot, fn) {
      const value = values.get(slot);
      if (!value) return Promise.reject(new Error(`no secret is set for "${slot}"`));
      used.push(slot);
      return fn(value);
    },
  };
}
