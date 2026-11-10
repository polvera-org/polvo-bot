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
