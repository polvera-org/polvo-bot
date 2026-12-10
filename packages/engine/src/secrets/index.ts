export {
  KEY_VERSION,
  MASTER_KEY_ENV,
  SECRET_FIELD_NAMES,
  masterKeyFromEnv,
  openSecrets,
  parseMasterKey,
  sealSecrets,
  secretFieldsOf,
} from "./crypto.js";
export type { SealBinding, SealedSecrets, SecretBag, SecretFieldName } from "./crypto.js";
export {
  CredentialDecryptError,
  CredentialHostError,
  CredentialNotFoundError,
  CredentialNotGrantedError,
  CredentialTypeError,
  CredentialsNotConfiguredError,
  SecretLeakError,
  SlotEmptyError,
} from "./errors.js";
export {
  KNOWN_PREFIXES,
  bagOf,
  gitAuthOf,
  hintFor,
  hintsOf,
  secretOf,
  secretStrings,
} from "./values.js";
export { createCredentialStore } from "./store.js";
export type {
  CredentialInput,
  CredentialPatchInput,
  CredentialPlan,
  CredentialStore,
  CredentialStoreOptions,
  GrantCheck,
  LentToken,
  ProxyAuth,
  RedactorSink,
  SlotInput,
  SpaceKey,
} from "./store.js";
