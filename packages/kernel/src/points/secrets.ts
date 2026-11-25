// Secret access for plugins (architecture 7.5). Only host code decrypts; a plugin sees a value
// only inside the callback, and the value never enters a prompt, tool result, event or log.

export type SecretValue =
  | { type: "api_key" | "bearer" | "token"; value: string }
  | { type: "basic"; username: string; password: string }
  | { type: "ssh_key"; privateKey: string };

/** Secret settings of one (space, plugin), by settings field key. */
export interface PluginSecrets {
  has(slot: string): Promise<boolean>;
  /** Decrypted only for the callback; stamps last-used. Rejects when the slot is empty. */
  use<T>(slot: string, fn: (secret: SecretValue) => Promise<T>): Promise<T>;
}

/**
 * The leak guard every `PluginSecrets.use` keeps (the engine's store and the test fakes alike):
 * a callback result that carries the secret it was given is refused. Code that needs a secret
 * for longer than one call does its work inside the callback (a lender), never returns it.
 */
export const SECRET_LEAK_MIN_LENGTH = 6;

/** The strings of a secret the guard looks for: its value, password or key (and the key's lines). */
export function secretStringsOf(secret: SecretValue): string[] {
  const out: string[] = [];
  if ("value" in secret && secret.value) out.push(secret.value);
  if ("password" in secret && secret.password) out.push(secret.password);
  if ("privateKey" in secret && secret.privateKey) {
    out.push(secret.privateKey);
    for (const line of secret.privateKey.split(/\r?\n/)) {
      const t = line.trim();
      if (t.length >= 16 && !t.startsWith("-----")) out.push(t);
    }
  }
  return out;
}

/** True when `result` (a string, or an object as JSON) contains one of `strings`. Binary is not read. */
export function carriesSecret(
  result: unknown,
  strings: readonly string[],
  minLength = SECRET_LEAK_MIN_LENGTH,
): boolean {
  const needles = strings.filter((s) => s.length >= minLength);
  if (needles.length === 0 || result === undefined || result === null) return false;
  let hay: string | undefined;
  if (typeof result === "string") hay = result;
  else if (typeof result === "object" && !ArrayBuffer.isView(result)) {
    try {
      hay = JSON.stringify(result);
    } catch {
      // ignore: not serializable, so it cannot reach a prompt or an event as is
      hay = undefined;
    }
  }
  return hay !== undefined && needles.some((n) => hay.includes(n));
}

export const SECRET_LEAK_MESSAGE = "a secret was returned from the callback that was given it; refused";
