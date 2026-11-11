import {
  carriesSecret,
  SECRET_LEAK_MESSAGE,
  secretStringsOf,
  type PluginSecrets,
  type SecretValue,
} from "../points/secrets.js";

export interface FakeSecrets extends PluginSecrets {
  set(slot: string, value: SecretValue | string): void;
  delete(slot: string): void;
  /** Slots read through `use`, in order. */
  used: string[];
}

/** What the fake throws for a callback that returns its secret: the engine store's `SecretLeakError`. */
export class FakeSecretLeakError extends Error {
  readonly code = "secret_leak";
  constructor() {
    super(SECRET_LEAK_MESSAGE);
    this.name = "SecretLeakError";
  }
}

/**
 * In-memory plugin secrets. A plain string is stored as an `api_key`. Keeps the real store's leak
 * guard: a `use` callback whose result carries the secret is refused, as in production.
 */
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
    async use(slot, fn) {
      const value = values.get(slot);
      if (!value) throw new Error(`no secret is set for "${slot}"`);
      used.push(slot);
      const result = await fn(Object.freeze({ ...value }));
      if (carriesSecret(result, secretStringsOf(value))) throw new FakeSecretLeakError();
      return result;
    },
  };
}
