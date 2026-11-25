// Errors of the secrets module. None carries a secret value, a ciphertext or a key.
import { CodedError } from "@polvo/base";

/** No `CREDENTIALS_MASTER_KEY` on this server. Credential routes answer 503 `not_configured`. */
export class CredentialsNotConfiguredError extends CodedError<"not_configured"> {
  constructor() {
    super("not_configured", "credentials master key is not configured");
    this.name = "CredentialsNotConfiguredError";
  }
}

/** Decryption or authentication failed. Deliberately says nothing about why. */
export class CredentialDecryptError extends CodedError<"decrypt_failed"> {
  constructor() {
    super("decrypt_failed", "credential could not be decrypted");
    this.name = "CredentialDecryptError";
  }
}

export class CredentialNotFoundError extends CodedError<"not_found"> {
  constructor(what = "credential") {
    super("not_found", `${what} not found`);
    this.name = "CredentialNotFoundError";
  }
}

/** A plugin slot has no credential stored. */
export class SlotEmptyError extends CodedError<"slot_empty"> {
  constructor(
    readonly pluginId: string,
    readonly slot: string,
  ) {
    super("slot_empty", `no secret is set for "${slot}" of plugin "${pluginId}"`);
    this.name = "SlotEmptyError";
  }
}

/** The caller's grant does not include the credential a slot resolves to (AGT-5). */
export class CredentialNotGrantedError extends CodedError<"not_granted"> {
  constructor(
    readonly pluginId: string,
    readonly slot: string,
  ) {
    super("not_granted", `the credential for "${slot}" of plugin "${pluginId}" is not granted`);
    this.name = "CredentialNotGrantedError";
  }
}

/** The credential's type cannot be used for this purpose (a `custom` row as a git credential). */
export class CredentialTypeError extends CodedError<"wrong_type"> {
  constructor(message: string) {
    super("wrong_type", message);
    this.name = "CredentialTypeError";
  }
}

/**
 * A `use` callback returned something containing the secret it was given. The value would have
 * left host code (into a tool result, an event, a prompt), so it is refused (SAFE-2, AGT-6).
 */
export class SecretLeakError extends CodedError<"secret_leak"> {
  constructor() {
    super("secret_leak", "a secret was returned from the callback that was given it; refused");
    this.name = "SecretLeakError";
  }
}

/** The credential's `allowedHosts` does not cover the host it was asked for (computer design 4.2). */
export class CredentialHostError extends CodedError<"host_not_allowed"> {
  constructor() {
    super("host_not_allowed", "the credential is not allowed for that host");
    this.name = "CredentialHostError";
  }
}
