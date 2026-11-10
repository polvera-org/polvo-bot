import { describe, expect, it } from "vitest";

import { REDACTED, createSecretRedactor, createStreamRedactor } from "../../src/index.js";

/** Small seeded PRNG (mulberry32), so a failure is reproducible from its seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Raise for a longer search: PROPERTY_RUNS=5000 pnpm test. */
const RUNS = Number(process.env.PROPERTY_RUNS ?? 400);

const pick = (r: () => number, s: string) => s[Math.floor(r() * s.length)]!;
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

/** Splits `text` into random chunks, some empty, some single characters. */
function chunks(r: () => number, text: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const n = r() < 0.1 ? 0 : int(r, 1, Math.max(1, Math.floor(text.length / 3)));
    out.push(text.slice(i, i + n));
    i += n;
  }
  return out;
}

function streamAll(redactor: ReturnType<typeof createSecretRedactor>, parts: string[]): string {
  const s = createStreamRedactor(redactor);
  let out = "";
  for (const p of parts) out += s.push(p);
  return out + s.flush();
}

describe("createStreamRedactor (property)", () => {
  it("a literal secret split anywhere across chunks never comes out, and output equals one-shot", () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      const r = rng(seed);
      // Secrets from an alphabet the filler text cannot produce.
      const secret = Array.from({ length: int(r, 8, 48) }, () =>
        pick(r, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"),
      ).join("");
      const redactor = createSecretRedactor({ secrets: [secret] });
      let text = "";
      const pieces = int(r, 1, 6);
      for (let i = 0; i < pieces; i++) {
        text += Array.from({ length: int(r, 0, 40) }, () => pick(r, "abc de\n.")).join("");
        if (r() < 0.7) text += secret;
      }
      const out = streamAll(redactor, chunks(r, text));
      expect(out, `seed ${seed}`).not.toContain(secret);
      expect(out, `seed ${seed}`).toBe(redactor.redact(text));
    }
  });

  it("a secret containing spaces, split across chunks, is masked", () => {
    for (let seed = 1; seed <= RUNS / 2; seed++) {
      const r = rng(seed * 7);
      const secret = "fake passphrase with spaces " + String(seed).padStart(4, "Q");
      const redactor = createSecretRedactor({ secrets: [secret] });
      const text = `start ${secret} middle ${secret}`;
      const out = streamAll(redactor, chunks(r, text));
      expect(out, `seed ${seed}`).not.toContain(secret);
      expect(out).toBe(`start ${REDACTED} middle ${REDACTED}`);
    }
  });

  it("a token shape split across chunks is masked, with its label", () => {
    const token = "ghp_" + "FAKE".repeat(9);
    const header = `Authorization: Bearer ${"FAKE".repeat(6)}`;
    for (let seed = 1; seed <= RUNS; seed++) {
      const r = rng(seed * 13);
      const redactor = createSecretRedactor();
      const text = `run: git push with ${token} then\n${header}\nok`;
      const out = streamAll(redactor, chunks(r, text));
      expect(out, `seed ${seed}`).not.toContain("FAKEFAKE");
      expect(out, `seed ${seed}`).toBe(redactor.redact(text));
    }
  });

  it("holds back only a bounded tail, and releases text as it becomes safe", () => {
    const redactor = createSecretRedactor({ secrets: ["fake-stream-secret"] });
    const s = createStreamRedactor(redactor);
    let out = s.push("hello there general kenobi ");
    expect(out.length).toBeGreaterThan(0);
    out += s.push("you are a bold one ");
    expect(s.held()).toBeLessThan(40);
    out += s.push("fake-stream-");
    out += s.push("secret end");
    out += s.flush();
    expect(out).toBe(`hello there general kenobi you are a bold one ${REDACTED} end`);
  });

  it("a long unbroken run past maxHold is released", () => {
    const redactor = createSecretRedactor();
    const s = createStreamRedactor(redactor, { maxHold: 64 });
    const out = s.push("x".repeat(500));
    expect(out.length).toBeGreaterThan(0);
    expect(s.held()).toBeLessThanOrEqual(64);
  });
});
