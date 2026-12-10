// Credential storage and the one decrypt path (architecture 7.5). Ported from
// `ref-a:apps/api/src/services/credentials/service.ts`, reshaped around the kernel's `SecretValue`
// and `PluginSecrets`, and around the repositories of `@polvo/db`.
//
// Rules this file keeps:
// - Plaintext exists only inside a callback (`withSecret`, `PluginSecrets.use`, `withGitAuth`,
//   `lendToken`, `withProxyAuth`). Nothing here returns a secret, and a callback that returns its own secret is refused.
// - Metadata reads never select ciphertext (the db repos guarantee it).
// - Every write refreshes the redactor's copy of the space's secret values.
import { PROXYABLE_CREDENTIAL_TYPES } from "@polvo/base";
import {
  carriesSecret,
  SECRET_LEAK_MIN_LENGTH,
  type Grants,
  type PluginSecrets,
  type SecretValue,
  type SpaceRef,
} from "@polvo/kernel";
import {
  createSealedCredential,
  deleteCredential,
  getCredential,
  getCredentialBySlot,
  getCredentialSecret,
  listCredentials,
  openCredential,
  updateSealedCredential,
  upsertSealedSlotCredential,
} from "@polvo/db";
import type { AuditInput, CredentialMeta, CredentialSeal } from "@polvo/db";
import type { GitAuth } from "@polvo/workspaces";

import { forget, openSecrets, parseMasterKey, sealSecrets, secretFieldsOf } from "./crypto.js";
import type { SealedSecrets, SecretBag } from "./crypto.js";
import {
  CredentialHostError,
  CredentialNotFoundError,
  CredentialNotGrantedError,
  CredentialsNotConfiguredError,
  CredentialTypeError,
  SecretLeakError,
  SlotEmptyError,
} from "./errors.js";
import { bagOf, gitAuthOf, hintsOf, secretOf, secretStrings } from "./values.js";

/** The part of a space this module needs. A kernel `SpaceRef` fits. */
export type SpaceKey = Pick<SpaceRef, "id" | "schemaName">;

export interface CredentialInput {
  label: string;
  secret: SecretValue;
  notes?: string;
  /** Non-secret settings: `username` for an HTTPS git token, `knownHosts` for an SSH key. */
  config?: Record<string, unknown>;
  allowedHosts?: string[] | null;
}

export interface CredentialPatchInput {
  label?: string;
  notes?: string;
  config?: Record<string, unknown>;
  allowedHosts?: string[] | null;
  /** Replaces the secret. Its type must match the stored type. */
  secret?: SecretValue;
}

/**
 * A credential patch decided on the row as the update's transaction holds it (#406): a change built
 * on `current` (a config field) loses nothing another write saved meanwhile, and a throw refuses it
 * with nothing written. `audit` is appended in the same transaction; it must not carry the secret.
 */
export type CredentialPlan = (
  current: CredentialMeta,
) => CredentialPatchInput & { audit?: AuditInput | undefined };

export interface SlotInput {
  pluginId: string;
  slot: string;
  secret: SecretValue;
  /** Default `<pluginId>: <slot>`. Labels are unique per space. */
  label?: string;
}

/** An https token lent to the credential broker for one command (agent's computer design 4.2). */
export interface LentToken {
  username: string;
  token: string;
}

/** The header the credential proxy adds to one forwarded request (#330). */
export interface ProxyAuth {
  headerName: "authorization";
  /** `Bearer <secret>`. */
  headerValue: string;
}

/** Result of checking a tool's credential slots against a caller's grant (pipeline step 2). */
export type GrantCheck =
  | { ok: true; credentialIds: string[]; unset: string[] }
  /** `missing` names the slots whose credential is not granted. Never the credential itself. */
  | { ok: false; missing: string[]; unset: string[] };

/** Where the redactor learns a space's secret values. */
export interface RedactorSink {
  setSource(key: string, values: Iterable<string>): void;
  clearSource(key: string): void;
}

export interface CredentialStore {
  /** False when `CREDENTIALS_MASTER_KEY` is absent: writes and decrypts throw `not_configured`. */
  readonly configured: boolean;

  // Metadata (no ciphertext, no values). Works without a master key.
  list(space: SpaceKey, opts?: { pluginId?: string }): Promise<CredentialMeta[]>;
  get(space: SpaceKey, id: string): Promise<CredentialMeta | null>;

  // Writes.
  create(space: SpaceKey, input: CredentialInput): Promise<CredentialMeta>;
  update(
    space: SpaceKey,
    id: string,
    patch: CredentialPatchInput | CredentialPlan,
  ): Promise<CredentialMeta | null>;
  delete(space: SpaceKey, id: string): Promise<boolean>;
  /** Stores a plugin's secret settings field (PLG-9): one credential per (plugin, slot). */
  setSlot(space: SpaceKey, input: SlotInput): Promise<CredentialMeta>;
  clearSlot(space: SpaceKey, pluginId: string, slot: string): Promise<boolean>;

  /**
   * THE single decrypt path. Decrypts one credential for the duration of `fn` and stamps
   * `last_used_at`. Host code only: never wire it to a route, a tool result, a log or a prompt.
   */
  withSecret<T>(space: SpaceKey, id: string, fn: (secret: SecretValue) => Promise<T>): Promise<T>;
  /** A workspace's clone or push credential as git auth, for one host action. */
  withGitAuth<T>(space: SpaceKey, id: string, fn: (auth: GitAuth) => Promise<T>): Promise<T>;
  /**
   * The broker's lend (agent's computer design 4.2): an https token credential as user name and
   * token, for `fn` to write into one answer. `fn` returns nothing, so the token cannot be kept
   * past the callback. An SSH key or a `basic` credential (a user's password) is refused with
   * `wrong_type`; a `host` outside the credential's `allowedHosts`, when it has a list, with
   * `host_not_allowed`. Both are checked before anything is decrypted.
   */
  lendToken(
    space: SpaceKey,
    id: string,
    host: string,
    fn: (lent: LentToken) => Promise<void>,
  ): Promise<void>;
  /**
   * The credential proxy's header (#330): a saved key as `Authorization: Bearer <secret>`, for `fn`
   * to put on one request to `host`. `fn` returns nothing; a result that carries the key is refused.
   * Checked before anything is decrypted: a key that belongs to a plugin, or whose secret is not one
   * header value (`basic`, an SSH key), is refused with `wrong_type`; a `host` the key's
   * `allowedHosts` does not name, or a key with no list, with `host_not_allowed`.
   */
  withProxyAuth(
    space: SpaceKey,
    id: string,
    host: string,
    fn: (auth: ProxyAuth) => Promise<void> | void,
  ): Promise<void>;

  /** Secret settings of one (space, plugin), by slot. What `createKernel({ secrets })` takes. */
  pluginSecrets(space: SpaceKey, pluginId: string): PluginSecrets;
  /**
   * The same, limited to a caller's credential grant: `use` of a slot whose credential is not in
   * `granted` throws `not_granted`, and `has` answers false. For `ToolCallContext.secrets`.
   */
  toolSecrets(space: SpaceKey, pluginId: string, granted: Grants["credentials"]): PluginSecrets;
  /** Resolves a tool's slots and checks them against a grant (AGT-5). Unset slots are listed, not refused. */
  checkGrant(
    space: SpaceKey,
    q: { pluginId: string; slots: readonly string[]; granted: Grants["credentials"] },
  ): Promise<GrantCheck>;

  /** Decrypts every credential of the space into the redactor (on space open). Returns how many. */
  loadSpace(space: SpaceKey): Promise<number>;
  /** Forgets a closed space's values in the redactor. */
  unloadSpace(spaceId: string): void;
}

export interface CredentialStoreOptions {
  /** `CREDENTIALS_MASTER_KEY` (64 hex) or its bytes. Absent: `configured` is false. */
  masterKey: Buffer | string | null | undefined;
  redactor?: RedactorSink;
  /** Strings at least this long are checked for in what a callback returns. Default 6. */
  leakCheckMinLength?: number;
}

/**
 * `host` is on a credential's `allowedHosts`: the same name (any case), or under a `*.` pattern
 * (`*.example.com` covers `api.example.com`, not `example.com`). An empty list allows nothing.
 */
export function hostAllowed(patterns: readonly string[], host: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (!h) return false;
  return patterns.some((raw) => {
    const p = raw.trim().toLowerCase();
    if (p.startsWith("*.")) return h.endsWith(p.slice(1)) && h.length > p.length - 1;
    return p === h;
  });
}

const sourceKey = (spaceId: string) => `credentials:${spaceId}`;
const EMPTY = Buffer.alloc(0);

export function createCredentialStore(opts: CredentialStoreOptions): CredentialStore {
  const masterKey =
    typeof opts.masterKey === "string"
      ? parseMasterKey(opts.masterKey)
      : opts.masterKey
        ? Buffer.from(opts.masterKey)
        : null;
  const leakMin = opts.leakCheckMinLength ?? SECRET_LEAK_MIN_LENGTH;

  const key = (): Buffer => {
    if (!masterKey) throw new CredentialsNotConfiguredError();
    return masterKey;
  };

  const sealedOf = (row: {
    ciphertext: Buffer;
    iv: Buffer;
    authTag: Buffer;
    keyVersion: number;
  }): SealedSecrets => ({
    ciphertext: row.ciphertext,
    iv: row.iv,
    authTag: row.authTag,
    keyVersion: row.keyVersion,
  });

  /** Seals `secret` for a row id: the patch that binds it, written inside the usecase's transaction. */
  const sealFor =
    (space: SpaceKey, secret: SecretValue): CredentialSeal =>
    (id) => {
      const bag = bagOf(secret);
      try {
        const sealed = sealSecrets(key(), { spaceId: space.id, credentialId: id }, bag);
        return {
          type: secret.type,
          secretFields: secretFieldsOf(bag),
          hints: hintsOf(bag),
          ...sealed,
        };
      } finally {
        forget(bag);
      }
    };

  /** A placeholder row: the id must exist before the ciphertext can be bound to it. */
  const placeholder = { ciphertext: EMPTY, iv: EMPTY, authTag: EMPTY };

  const reload = async (space: SpaceKey): Promise<number> => {
    if (!opts.redactor || !masterKey) return 0;
    const values: string[] = [];
    for (const meta of await listCredentials(space)) {
      const row = await getCredentialSecret(space, meta.id);
      if (!row || row.ciphertext.length === 0) continue;
      let bag: SecretBag;
      try {
        bag = openSecrets(masterKey, { spaceId: space.id, credentialId: row.id }, sealedOf(row));
      } catch {
        // ignore: an undecryptable row has nothing the redactor could match anyway
        continue;
      }
      values.push(...secretStrings(bag));
      forget(bag);
    }
    opts.redactor.setSource(sourceKey(space.id), values);
    const n = values.length;
    values.length = 0;
    return n;
  };

  /** Refuses a callback result that carries the secret it was given. */
  const guard = <T>(result: T, strings: string[]): T => {
    // The kernel's check, so the test fakes refuse exactly what this store refuses.
    if (carriesSecret(result, strings, leakMin)) throw new SecretLeakError();
    return result;
  };

  const open = async (space: SpaceKey, id: string) => {
    const k = key();
    // Decrypt inside the transaction: a failed decrypt rolls back the `last_used_at` stamp.
    const opened = await openCredential(space, id, (row, meta) => {
      const bag = openSecrets(k, { spaceId: space.id, credentialId: id }, sealedOf(row));
      return {
        type: row.type,
        config: (meta?.config ?? {}) as Record<string, unknown>,
        allowedHosts: meta?.allowedHosts ?? null,
        bag,
      };
    });
    if (!opened) throw new CredentialNotFoundError();
    return opened;
  };

  async function withSecret<T>(
    space: SpaceKey,
    id: string,
    fn: (secret: SecretValue) => Promise<T>,
  ): Promise<T> {
    const { type, bag } = await open(space, id);
    const strings = secretStrings(bag);
    try {
      const secret = Object.freeze(secretOf(type, bag));
      return guard(await fn(secret), strings);
    } finally {
      forget(bag);
      strings.length = 0;
    }
  }

  async function withGitAuth<T>(
    space: SpaceKey,
    id: string,
    fn: (auth: GitAuth) => Promise<T>,
  ): Promise<T> {
    const { type, config, bag } = await open(space, id);
    const strings = secretStrings(bag);
    try {
      const auth = Object.freeze(gitAuthOf(secretOf(type, bag), config));
      return guard(await fn(auth), strings);
    } finally {
      forget(bag);
      strings.length = 0;
    }
  }

  async function lendToken(
    space: SpaceKey,
    id: string,
    host: string,
    fn: (lent: LentToken) => Promise<void>,
  ): Promise<void> {
    const meta = await getCredential(space, id);
    if (!meta) throw new CredentialNotFoundError();
    // Review M2: a user name and password is never handed to an agent, and the owner's host list
    // binds the broker as it binds `withGitAuth`'s callers.
    if (meta.type === "basic")
      throw new CredentialTypeError("a user name and password cannot be lent to an agent");
    if (meta.allowedHosts && !hostAllowed(meta.allowedHosts, host)) throw new CredentialHostError();
    const { type, config, bag } = await open(space, id);
    const strings = secretStrings(bag);
    try {
      if (type === "basic")
        throw new CredentialTypeError("a user name and password cannot be lent to an agent");
      const auth = gitAuthOf(secretOf(type, bag), config);
      if (auth.kind !== "token")
        throw new CredentialTypeError("an SSH key cannot be lent as an https token");
      guard(await fn(Object.freeze({ username: auth.username, token: auth.token })), strings);
    } finally {
      forget(bag);
      strings.length = 0;
    }
  }

  const proxyable = (type: string) =>
    (PROXYABLE_CREDENTIAL_TYPES as readonly string[]).includes(type);
  const NOT_PROXYABLE =
    "only an API key or token that belongs to no plugin can be used through the proxy";

  async function withProxyAuth(
    space: SpaceKey,
    id: string,
    host: string,
    fn: (auth: ProxyAuth) => Promise<void> | void,
  ): Promise<void> {
    // Unlike `lendToken`, no list means no host: a key reaches only the domains its owner named.
    const meta = await getCredential(space, id);
    if (!meta) throw new CredentialNotFoundError();
    if (meta.pluginId !== null || !proxyable(meta.type))
      throw new CredentialTypeError(NOT_PROXYABLE);
    if (!meta.allowedHosts || !hostAllowed(meta.allowedHosts, host))
      throw new CredentialHostError();
    const { type, allowedHosts, bag } = await open(space, id);
    const strings = secretStrings(bag);
    try {
      // The row could have changed between the read and the decrypt: check the type and the host
      // list again on the row that was decrypted, so a list the owner just narrowed applies.
      if (!proxyable(type)) throw new CredentialTypeError(NOT_PROXYABLE);
      if (!allowedHosts || !hostAllowed(allowedHosts, host)) throw new CredentialHostError();
      const secret = secretOf(type, bag);
      if (!("value" in secret)) throw new CredentialTypeError(NOT_PROXYABLE);
      const headerValue = `Bearer ${secret.value}`;
      strings.push(headerValue);
      guard(
        await fn(Object.freeze({ headerName: "authorization" as const, headerValue })),
        strings,
      );
    } finally {
      forget(bag);
      strings.length = 0;
    }
  }

  const slotId = async (space: SpaceKey, pluginId: string, slot: string) =>
    (await getCredentialBySlot(space, pluginId, slot))?.id ?? null;

  const isGranted = (granted: Grants["credentials"], id: string) =>
    granted === "plugin_slots" || granted.includes(id);

  const store: CredentialStore = {
    configured: masterKey !== null,

    list: (space, o = {}) => listCredentials(space, o),
    get: (space, id) => getCredential(space, id),

    async create(space, input) {
      key();
      const meta = await createSealedCredential(
        space,
        {
          label: input.label,
          type: input.secret.type,
          notes: input.notes ?? "",
          config: input.config ?? {},
          allowedHosts: input.allowedHosts ?? null,
          ...placeholder,
        },
        sealFor(space, input.secret),
      );
      await reload(space);
      return meta;
    },

    async update(space, id, patchOrPlan) {
      if (typeof patchOrPlan !== "function" && patchOrPlan.secret) key();
      const plan: CredentialPlan =
        typeof patchOrPlan === "function" ? patchOrPlan : () => patchOrPlan;
      let rotated = false;
      const meta = await updateSealedCredential(space, id, (current) => {
        const { audit, ...patch } = plan(current);
        if (patch.secret) key();
        if (patch.secret && patch.secret.type !== current.type) {
          throw new Error(
            `a "${current.type}" credential cannot take a "${patch.secret.type}" secret`,
          );
        }
        const rest = {
          ...(patch.label !== undefined ? { label: patch.label } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
          ...(patch.config !== undefined ? { config: patch.config } : {}),
          ...(patch.allowedHosts !== undefined ? { allowedHosts: patch.allowedHosts } : {}),
        };
        rotated = patch.secret !== undefined;
        // A fresh IV every time the secret is written, even when it did not change.
        return { patch: rest, seal: patch.secret ? sealFor(space, patch.secret) : undefined, audit };
      });
      if (meta && rotated) await reload(space);
      return meta;
    },

    async delete(space, id) {
      const gone = await deleteCredential(space, id);
      if (gone) await reload(space);
      return gone;
    },

    async setSlot(space, input) {
      key();
      // The upsert takes the row lock, so two saves of one slot serialize.
      const meta = await upsertSealedSlotCredential(
        space,
        {
          pluginId: input.pluginId,
          slot: input.slot,
          label: input.label ?? `${input.pluginId}: ${input.slot}`,
          type: input.secret.type,
          ...placeholder,
        },
        sealFor(space, input.secret),
      );
      await reload(space);
      return meta;
    },

    async clearSlot(space, pluginId, slot) {
      const id = await slotId(space, pluginId, slot);
      return id ? store.delete(space, id) : false;
    },

    withSecret,
    withGitAuth,
    lendToken,
    withProxyAuth,

    pluginSecrets(space, pluginId) {
      return store.toolSecrets(space, pluginId, "plugin_slots");
    },

    toolSecrets(space, pluginId, granted) {
      return {
        async has(slot) {
          const id = await slotId(space, pluginId, slot);
          return id !== null && isGranted(granted, id);
        },
        async use(slot, fn) {
          const id = await slotId(space, pluginId, slot);
          if (!id) throw new SlotEmptyError(pluginId, slot);
          if (!isGranted(granted, id)) throw new CredentialNotGrantedError(pluginId, slot);
          return withSecret(space, id, fn);
        },
      };
    },

    async checkGrant(space, q) {
      const resolved: { slot: string; id: string | null }[] = [];
      for (const slot of new Set(q.slots)) {
        resolved.push({
          slot,
          id: (await getCredentialBySlot(space, q.pluginId, slot))?.id ?? null,
        });
      }
      const unset = resolved.filter((r) => r.id === null).map((r) => r.slot);
      const set = resolved.filter((r): r is { slot: string; id: string } => r.id !== null);
      const missing = set.filter((r) => !isGranted(q.granted, r.id)).map((r) => r.slot);
      if (missing.length > 0) return { ok: false, missing, unset };
      return { ok: true, credentialIds: set.map((r) => r.id), unset };
    },

    loadSpace: reload,
    unloadSpace(spaceId) {
      opts.redactor?.clearSource(sourceKey(spaceId));
    },
  };
  return store;
}
