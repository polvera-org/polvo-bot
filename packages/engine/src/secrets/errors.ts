// Errors of the secrets module. None carries a secret value, a ciphertext or a key.

/** No `CREDENTIALS_MASTER_KEY` on this server. Credential routes answer 503 `not_configured`. */
export class CredentialsNotConfiguredError extends Error {
  readonly code = "not_configured";
  constructor() {
    super("credentials master key is not configured");
    this.name = "CredentialsNotConfiguredError";
  }
}

/** Decryption or authentication failed. Deliberately says nothing about why. */
export class CredentialDecryptError extends Error {
  readonly code = "decrypt_failed";
  constructor() {
    super("credential could not be decrypted");
    this.name = "CredentialDecryptError";
  }
}

export class CredentialNotFoundError extends Error {
  readonly code = "not_found";
  constructor(what = "credential") {
    super(`${what} not found`);
    this.name = "CredentialNotFoundError";
  }
}

/** A plugin slot has no credential stored. */
export class SlotEmptyError extends Error {
  readonly code = "slot_empty";
  constructor(
    readonly pluginId: string,
    readonly slot: string,
  ) {
    super(`no secret is set for "${slot}" of plugin "${pluginId}"`);
    this.name = "SlotEmptyError";
  }
}

/** The caller's grant does not include the credential a slot resolves to (AGT-5). */
export class CredentialNotGrantedError extends Error {
  readonly code = "not_granted";
  constructor(
    readonly pluginId: string,
    readonly slot: string,
  ) {
    super(`the credential for "${slot}" of plugin "${pluginId}" is not granted`);
    this.name = "CredentialNotGrantedError";
  }
}

/** The credential's type cannot be used for this purpose (a `custom` row as a git credential). */
export class CredentialTypeError extends Error {
  readonly code = "wrong_type";
  constructor(message: string) {
    super(message);
    this.name = "CredentialTypeError";
  }
}

/**
 * A `use` callback returned something containing the secret it was given. The value would have
 * left host code (into a tool result, an event, a prompt), so it is refused (SAFE-2, AGT-6).
 */
export class SecretLeakError extends Error {
  readonly code = "secret_leak";
  constructor() {
    super("a secret was returned from the callback that was given it; refused");
    this.name = "SecretLeakError";
  }
}

/** The credential's `allowedHosts` does not cover the host it was asked for (computer design 4.2). */
export class CredentialHostError extends Error {
  readonly code = "host_not_allowed";
  constructor() {
    super("the credential is not allowed for that host");
    this.name = "CredentialHostError";
  }
}
