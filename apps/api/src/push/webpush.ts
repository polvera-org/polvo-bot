// Web Push on node:crypto alone: the message encryption of RFC 8291 (aes128gcm, RFC 8188) and
// the VAPID authorization of RFC 8292. Small and fully specified, so no dependency: the
// `web-push` package was not in the store, and this is the part of it we need.
//
// A sender hands one encrypted message to the browser vendor's push service (Apple, Google,
// Mozilla, Microsoft) and reports what the service said. It never logs the endpoint or the keys.
import {
  createCipheriv,
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  randomBytes,
  sign,
} from "node:crypto";

import { errorMessage } from "@polvo/base";
import { PUSH_FINGERPRINT_LENGTH } from "@polvo/shared";

export interface VapidKeys {
  /** Uncompressed P-256 public key, base64url (65 bytes). */
  publicKey: string;
  /** P-256 private scalar, base64url (32 bytes). */
  privateKey: string;
  /** `mailto:` or `https:` contact the push services may use. */
  subject: string;
}

/** What a sender needs of a stored subscription. */
export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface SendOptions {
  /** Seconds the push service keeps it for an offline device. */
  ttl: number;
  urgency?: "very-low" | "low" | "normal" | "high";
  /** Replaces an undelivered message with the same topic (≤ 32 base64url characters). */
  topic?: string;
}

/** `gone`: 404 or 410, the subscription will never work again. */
export type SendResult =
  | { status: "sent" }
  | { status: "gone"; code: number }
  | { status: "failed"; code: number | null; reason: string };

export interface PushSender {
  send(target: PushTarget, payload: string, opts: SendOptions): Promise<SendResult>;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: Uint8Array; signal?: AbortSignal },
) => Promise<{ status: number; text(): Promise<string> }>;

export const b64url = {
  encode: (b: Uint8Array): string => Buffer.from(b).toString("base64url"),
  decode: (s: string): Buffer => Buffer.from(s, "base64url"),
};

/** The device fingerprint `@polvo/shared` describes (`PUSH_FINGERPRINT_LENGTH`). */
export const endpointFingerprint = (endpoint: string): string =>
  createHash("sha256").update(endpoint, "utf8").digest("base64url").slice(0, PUSH_FINGERPRINT_LENGTH);

/** A fresh VAPID key pair (`polvo vapid-keys`). */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  // Node drops the private key's leading zero bytes (about 1 key in 256): pad it back to 32.
  const privateKey = Buffer.alloc(32);
  const raw = ecdh.getPrivateKey();
  raw.copy(privateKey, 32 - raw.length);
  return { publicKey: ecdh.getPublicKey("base64url"), privateKey: b64url.encode(privateKey) };
}

/**
 * The private key's 32 bytes. Keys made before generateVapidKeys() padded them lost their leading
 * zero bytes (31 bytes, about 1 key in 256; 30 bytes, 1 in 65536): padded back here, so a server
 * configured with one keeps working. Anything shorter is left alone (and refused).
 */
function privateKeyBytes(privateKey: string): Buffer {
  const raw = b64url.decode(privateKey);
  if (raw.length < 30 || raw.length >= 32) return raw;
  const padded = Buffer.alloc(32);
  raw.copy(padded, 32 - raw.length);
  return padded;
}

/** Problems with a VAPID key pair, in words; empty when it is usable. */
export function checkVapidKeys(publicKey: string, privateKey: string): string[] {
  const pub = b64url.decode(publicKey);
  const priv = privateKeyBytes(privateKey);
  if (pub.length !== 65 || pub[0] !== 0x04)
    return ["POLVO_VAPID_PUBLIC_KEY must be an uncompressed P-256 public key in base64url (87 characters)."];
  if (priv.length !== 32) return ["POLVO_VAPID_PRIVATE_KEY must be a P-256 private key in base64url (43 characters)."];
  try {
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(priv);
    if (!ecdh.getPublicKey().equals(pub))
      return ["POLVO_VAPID_PUBLIC_KEY and POLVO_VAPID_PRIVATE_KEY are not a pair."];
  } catch {
    // ignore: reported as a problem
    return ["POLVO_VAPID_PRIVATE_KEY is not a valid P-256 private key."];
  }
  return [];
}

const hmac = (key: Uint8Array, data: Uint8Array): Buffer => createHmac("sha256", key).update(data).digest();

/** RFC 8291 §3.4 and RFC 8188 §2: the one-record aes128gcm body for this payload. */
export function encryptPayload(
  target: { p256dh: string; auth: string },
  plaintext: Uint8Array,
  /** Tests pin these (the RFC 8291 appendix); a real send draws fresh ones. */
  fixed?: { serverPrivateKey: Uint8Array; salt: Uint8Array },
): Buffer {
  const uaPublic = b64url.decode(target.p256dh);
  const authSecret = b64url.decode(target.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error("p256dh is not an uncompressed P-256 key");
  if (authSecret.length !== 16) throw new Error("auth is not 16 bytes");

  const ecdh = createECDH("prime256v1");
  if (fixed) ecdh.setPrivateKey(fixed.serverPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const salt = fixed ? Buffer.from(fixed.salt) : randomBytes(16);
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  // IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" || 0x00 || ua_public || as_public, 32)
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "latin1"), uaPublic, asPublic, Buffer.from([1])]);
  const ikm = hmac(prkKey, keyInfo);
  // RFC 8188: CEK and nonce from HKDF(salt, IKM).
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "latin1")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "latin1")).subarray(0, 12);

  const recordSize = 4096;
  // One record: the plaintext, then the last-record delimiter 0x02, no padding.
  if (plaintext.length + 1 + 16 > recordSize - 86) throw new Error("payload too large for one record");
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(recordSize, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** RFC 8292: `vapid t=<ES256 JWT>, k=<public key>` for the push service's origin. */
export function vapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  nowS: number = Math.floor(Date.now() / 1000),
): string {
  const aud = new URL(endpoint).origin;
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  // At most 24 h by the RFC; 12 h leaves room for a skewed clock.
  const unsigned = `${enc({ typ: "JWT", alg: "ES256" })}.${enc({ aud, exp: nowS + 12 * 3600, sub: keys.subject })}`;
  const pub = b64url.decode(keys.publicKey);
  const key = createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: b64url.encode(privateKeyBytes(keys.privateKey)),
      x: b64url.encode(pub.subarray(1, 33)),
      y: b64url.encode(pub.subarray(33, 65)),
    },
    format: "jwk",
  });
  const sig = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${sig.toString("base64url")}, k=${keys.publicKey}`;
}

/**
 * Hosts of the browser vendors' push services. A subscription naming any other host is refused,
 * so the server cannot be made to POST to an address of someone's choosing (SSRF).
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^(?:[a-z0-9-]+\.)*push\.apple\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^(?:[a-z0-9-]+\.)*notify\.windows\.com$/,
];

export function isPushServiceUrl(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    // ignore: not a URL, so not a push service
    return false;
  }
  return u.protocol === "https:" && !u.username && !u.password && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
}

const SEND_TIMEOUT_MS = 10_000;

/** The real sender: encrypt, sign, POST. */
export function createWebPushSender(o: { vapid: VapidKeys; fetch?: FetchLike; timeoutMs?: number }): PushSender {
  const doFetch: FetchLike = o.fetch ?? ((url, init) => fetch(url, init));
  return {
    async send(target, payload, opts) {
      if (!isPushServiceUrl(target.endpoint))
        return { status: "failed", code: null, reason: "not a known push service" };
      let body: Buffer;
      try {
        body = encryptPayload(target, Buffer.from(payload, "utf8"));
      } catch (err) {
        return { status: "failed", code: null, reason: errorMessage(err) };
      }
      const headers: Record<string, string> = {
        authorization: vapidAuthorization(target.endpoint, o.vapid),
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(opts.ttl),
        urgency: opts.urgency ?? "normal",
      };
      if (opts.topic) headers.topic = opts.topic;
      try {
        const res = await doFetch(target.endpoint, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.timeout(o.timeoutMs ?? SEND_TIMEOUT_MS),
        });
        if (res.status >= 200 && res.status < 300) return { status: "sent" };
        if (res.status === 404 || res.status === 410) return { status: "gone", code: res.status };
        // The service's own words, short: they say what was wrong (a bad JWT, a payload too big).
        const text = (await res.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 160); // ignore: no body, the status says it
        return { status: "failed", code: res.status, reason: text || `HTTP ${res.status}` };
      } catch (err) {
        return { status: "failed", code: null, reason: err instanceof Error ? err.name : "network error" };
      }
    },
  };
}

/** A topic the push service accepts: ≤ 32 characters of the URL-safe alphabet. */
export const topicOf = (tag: string): string =>
  createHash("sha256").update(tag).digest("base64url").slice(0, 32);
