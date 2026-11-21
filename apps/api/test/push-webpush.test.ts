// The Web Push crypto against the RFC 8291 appendix A vector, a decrypt as a browser would, the
// VAPID JWT checked with the public key, and the sender's answers. No push service is called.
import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from "node:crypto";

import { describe, expect, it } from "vitest";

import { ConfigError, loadConfig } from "../src/config.js";
import { main } from "../src/ops/cli.js";
import {
  b64url,
  checkVapidKeys,
  createWebPushSender,
  encryptPayload,
  endpointFingerprint,
  generateVapidKeys,
  isPushServiceUrl,
  topicOf,
  vapidAuthorization,
} from "../src/push/webpush.js";
import type { FetchLike } from "../src/push/webpush.js";

// RFC 8291, Appendix A.
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

/** What a browser does with the body: RFC 8291 from the user agent's side. */
function decrypt(body: Buffer, uaPrivate: string, auth: string): string {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  expect(rs).toBe(4096);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(b64url.decode(uaPrivate));
  const uaPublic = ecdh.getPublicKey();
  const secret = ecdh.computeSecret(asPublic);
  const h = (k: Uint8Array, d: Uint8Array) => createHmac("sha256", k).update(d).digest();
  const ikm = h(
    h(b64url.decode(auth), secret),
    Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]),
  );
  const prk = h(salt, ikm);
  const cek = h(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = h(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2);
  return plain.subarray(0, plain.length - 1).toString("utf8");
}

describe("encryptPayload (RFC 8291)", () => {
  it("matches the appendix A test vector byte for byte", () => {
    const out = encryptPayload(
      { p256dh: RFC.uaPublic, auth: RFC.auth },
      Buffer.from(RFC.plaintext),
      { serverPrivateKey: b64url.decode(RFC.asPrivate), salt: b64url.decode(RFC.salt) },
    );
    expect(out.toString("base64url")).toBe(RFC.body);
  });

  it("decrypts as a browser would, with fresh keys and salt each time", () => {
    const ua = createECDH("prime256v1");
    ua.generateKeys();
    const target = { p256dh: ua.getPublicKey("base64url"), auth: b64url.encode(Buffer.alloc(16, 7)) };
    const a = encryptPayload(target, Buffer.from('{"title":"Hi"}'));
    const b = encryptPayload(target, Buffer.from('{"title":"Hi"}'));
    expect(a.equals(b)).toBe(false);
    expect(decrypt(a, ua.getPrivateKey("base64url"), target.auth)).toBe('{"title":"Hi"}');
    expect(decrypt(b, ua.getPrivateKey("base64url"), target.auth)).toBe('{"title":"Hi"}');
  });

  it("refuses keys of the wrong shape and payloads too large for one record", () => {
    expect(() => encryptPayload({ p256dh: "AAAA", auth: RFC.auth }, Buffer.from("x"))).toThrow();
    expect(() => encryptPayload({ p256dh: RFC.uaPublic, auth: "AAAA" }, Buffer.from("x"))).toThrow();
    expect(() =>
      encryptPayload({ p256dh: RFC.uaPublic, auth: RFC.auth }, Buffer.alloc(4000)),
    ).toThrow(/too large/);
  });
});

describe("VAPID (RFC 8292)", () => {
  const keys = { ...generateVapidKeys(), subject: "mailto:owner@example.com" };

  it("signs an ES256 JWT for the push service's origin, verifiable with the public key", () => {
    const header = vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", keys, 1_800_000_000);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    expect(m).not.toBeNull();
    const [, h, c, s, k] = m!;
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(Buffer.from(c!, "base64url").toString())).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: 1_800_000_000 + 12 * 3600,
      sub: "mailto:owner@example.com",
    });
    const pub = b64url.decode(keys.publicKey);
    const key = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: b64url.encode(pub.subarray(1, 33)), y: b64url.encode(pub.subarray(33)) },
      format: "jwk",
    });
    const ok = verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, b64url.decode(s!));
    expect(ok).toBe(true);
  });

  it("always makes a 32-byte private key, also when it starts with a zero byte", () => {
    // About 1 key in 256 starts with 0x00; 4000 keys miss one with odds of about 1 in 10^7.
    for (let i = 0; i < 4000; i++) {
      const k = generateVapidKeys();
      expect(b64url.decode(k.privateKey)).toHaveLength(32);
      expect(checkVapidKeys(k.publicKey, k.privateKey)).toEqual([]);
    }
  });

  it("still takes a private key stored without its leading zero byte (made before the padding)", () => {
    let k = generateVapidKeys();
    for (let i = 0; i < 20_000 && b64url.decode(k.privateKey)[0] !== 0; i++) k = generateVapidKeys();
    const raw = b64url.decode(k.privateKey);
    expect(raw[0]).toBe(0);
    const old = { publicKey: k.publicKey, privateKey: b64url.encode(raw.subarray(1)), subject: "mailto:o@example.com" };
    expect(b64url.decode(old.privateKey)).toHaveLength(31);
    expect(checkVapidKeys(old.publicKey, old.privateKey)).toEqual([]);

    const header = vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", old, 1_800_000_000);
    const [, h, c, sig] = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=/.exec(header)!;
    const pub = b64url.decode(old.publicKey);
    const key = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: b64url.encode(pub.subarray(1, 33)), y: b64url.encode(pub.subarray(33)) },
      format: "jwk",
    });
    expect(verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, b64url.decode(sig!))).toBe(true);
  });

  it("checks a key pair", () => {
    expect(checkVapidKeys(keys.publicKey, keys.privateKey)).toEqual([]);
    const other = generateVapidKeys();
    expect(checkVapidKeys(keys.publicKey, other.privateKey)[0]).toMatch(/not a pair/);
    expect(checkVapidKeys("short", keys.privateKey)[0]).toMatch(/PUBLIC_KEY/);
    expect(checkVapidKeys(keys.publicKey, "short")[0]).toMatch(/PRIVATE_KEY/);
  });
});

describe("the sender", () => {
  const vapid = { ...generateVapidKeys(), subject: "https://local.polvo.work" };
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const target = {
    endpoint: "https://web.push.apple.com/QGuQyavXutnMH",
    p256dh: ua.getPublicKey("base64url"),
    auth: b64url.encode(Buffer.alloc(16, 1)),
  };
  const answering = (status: number, text = ""): { fetch: FetchLike; calls: Parameters<FetchLike>[] } => {
    const calls: Parameters<FetchLike>[] = [];
    return {
      calls,
      fetch: (url, init) => {
        calls.push([url, init]);
        return Promise.resolve({ status, text: () => Promise.resolve(text) });
      },
    };
  };

  it("posts the encrypted body with the push headers", async () => {
    const f = answering(201);
    const sender = createWebPushSender({ vapid, fetch: f.fetch });
    const res = await sender.send(target, '{"title":"Ada needs your OK"}', { ttl: 3600, urgency: "high", topic: topicOf("approval:x") });
    expect(res).toEqual({ status: "sent" });
    const [url, init] = f.calls[0]!;
    expect(url).toBe(target.endpoint);
    expect(init.headers).toMatchObject({
      "content-encoding": "aes128gcm",
      ttl: "3600",
      urgency: "high",
      topic: topicOf("approval:x"),
    });
    expect(init.headers.authorization).toMatch(/^vapid t=.+, k=/);
    expect(decrypt(Buffer.from(init.body), ua.getPrivateKey("base64url"), target.auth)).toBe(
      '{"title":"Ada needs your OK"}',
    );
  });

  it("reports 404 and 410 as gone, other errors as failed", async () => {
    expect(await createWebPushSender({ vapid, fetch: answering(410).fetch }).send(target, "x", { ttl: 60 })).toEqual({
      status: "gone",
      code: 410,
    });
    expect(await createWebPushSender({ vapid, fetch: answering(404).fetch }).send(target, "x", { ttl: 60 })).toEqual({
      status: "gone",
      code: 404,
    });
    expect(
      await createWebPushSender({ vapid, fetch: answering(403, "  BadJwtToken \n").fetch }).send(target, "x", { ttl: 60 }),
    ).toEqual({ status: "failed", code: 403, reason: "BadJwtToken" });
    const throwing: FetchLike = () => Promise.reject(new TypeError("fetch failed"));
    expect(await createWebPushSender({ vapid, fetch: throwing }).send(target, "x", { ttl: 60 })).toEqual({
      status: "failed",
      code: null,
      reason: "TypeError",
    });
  });

  it("never posts to a host that is not a push service", async () => {
    const f = answering(201);
    const res = await createWebPushSender({ vapid, fetch: f.fetch }).send(
      { ...target, endpoint: "https://169.254.169.254/latest" },
      "x",
      { ttl: 60 },
    );
    expect(res.status).toBe("failed");
    expect(f.calls).toHaveLength(0);
  });
});

describe("VAPID configuration", () => {
  const base = {
    DATABASE_URL: "postgres://x@127.0.0.1/db",
    POLVO_DATA_DIR: "/tmp/x",
    POLVO_PUBLIC_URL: "http://127.0.0.1:4420/",
    BETTER_AUTH_SECRET: "a".repeat(32),
    POLVO_ISOLATION: "none",
    POLVO_UNSAFE_NO_ISOLATION: "1",
  };
  const pair = generateVapidKeys();
  const problems = (env: Record<string, string>): string => {
    try {
      loadConfig({ ...base, ...env });
      return "";
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      return (err as ConfigError).problems.join("\n");
    }
  };

  it("none of the three: push is off", () => {
    expect(loadConfig(base).vapid).toBeNull();
  });

  it("all three, valid: push is on", () => {
    const c = loadConfig({
      ...base,
      POLVO_VAPID_PUBLIC_KEY: pair.publicKey,
      POLVO_VAPID_PRIVATE_KEY: pair.privateKey,
      POLVO_VAPID_SUBJECT: "https://local.polvo.work",
    });
    expect(c.vapid).toEqual({ ...pair, subject: "https://local.polvo.work" });
  });

  it("some but not all, a broken pair or a bad subject fail at boot", () => {
    expect(problems({ POLVO_VAPID_PUBLIC_KEY: pair.publicKey })).toMatch(
      /POLVO_VAPID_PRIVATE_KEY and POLVO_VAPID_SUBJECT are missing/,
    );
    expect(
      problems({ POLVO_VAPID_PUBLIC_KEY: pair.publicKey, POLVO_VAPID_PRIVATE_KEY: generateVapidKeys().privateKey, POLVO_VAPID_SUBJECT: "mailto:a@b.co" }),
    ).toMatch(/not a pair/);
    expect(
      problems({ POLVO_VAPID_PUBLIC_KEY: pair.publicKey, POLVO_VAPID_PRIVATE_KEY: pair.privateKey, POLVO_VAPID_SUBJECT: "owner" }),
    ).toMatch(/POLVO_VAPID_SUBJECT/);
  });

  it("`polvo vapid-keys` prints a usable pair without a database", async () => {
    const lines: string[] = [];
    const code = await main(["vapid-keys"], {}, { out: { log: (m) => lines.push(m), error: (m) => lines.push(m) } });
    expect(code).toBe(0);
    const env = Object.fromEntries(lines.map((l) => l.split(/=(.*)/s).slice(0, 2) as [string, string]));
    expect(checkVapidKeys(env.POLVO_VAPID_PUBLIC_KEY!, env.POLVO_VAPID_PRIVATE_KEY!)).toEqual([]);
    expect(env.POLVO_VAPID_SUBJECT).toMatch(/^mailto:/);
  });
});

describe("helpers", () => {
  it("knows the push services and nothing else", () => {
    for (const ok of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://web.push.apple.com/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ])
      expect(isPushServiceUrl(ok), ok).toBe(true);
    for (const bad of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.test/x",
      "https://evilpush.apple.com.test/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "https://127.0.0.1/x",
      "not a url",
    ])
      expect(isPushServiceUrl(bad), bad).toBe(false);
  });

  it("fingerprints and topics are short and stable", () => {
    expect(endpointFingerprint("https://x")).toHaveLength(16);
    expect(endpointFingerprint("https://x")).toBe(endpointFingerprint("https://x"));
    expect(topicOf("run:abc")).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });
});
