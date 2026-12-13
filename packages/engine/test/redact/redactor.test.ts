import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  EngineError,
  REDACTED,
  createSecretRedactor,
  envSecrets,
  isSensitivePath,
  parseDotenv,
  pinoRedactHooks,
  redactingLogger,
} from "../../src/index.js";
import type { Logger } from "@polvo/kernel";

// Fixtures are built at runtime from obviously fake parts. None is a realistic secret.
const fake = (prefix: string, n = 24) => prefix + "FAKE0".repeat(Math.ceil(n / 5)).slice(0, n);

describe("createSecretRedactor", () => {
  it("masks literal values from every source, longest first", () => {
    const r = createSecretRedactor({ secrets: ["not-a-real-secret-1"] });
    r.setSource("credentials:a", ["not-a-real-secret-1-longer"]);
    expect(r.redact("x not-a-real-secret-1-longer y not-a-real-secret-1 z")).toBe(
      `x ${REDACTED} y ${REDACTED} z`,
    );
    expect(r.count()).toBeGreaterThanOrEqual(2);
  });

  it("ignores literals shorter than the minimum and replaces a source as a whole", () => {
    const r = createSecretRedactor();
    r.setSource("s", ["short", "placeholder-value-x"]);
    expect(r.redact("short placeholder-value-x")).toBe(`short ${REDACTED}`);
    r.setSource("s", ["placeholder-value-y"]);
    expect(r.redact("placeholder-value-x placeholder-value-y")).toBe(
      `placeholder-value-x ${REDACTED}`,
    );
    r.clearSource("s");
    expect(r.redact("placeholder-value-y")).toBe("placeholder-value-y");
  });

  it("masks the URL-encoded and JSON-escaped forms of a literal", () => {
    const r = createSecretRedactor({ secrets: ['p@ss w"rd/fake'] });
    expect(r.redact(`?k=${encodeURIComponent('p@ss w"rd/fake')}`)).toBe(`?k=${REDACTED}`);
    expect(r.redact(JSON.stringify({ k: 'p@ss w"rd/fake' }))).toBe(`{"k":"${REDACTED}"}`);
  });

  it("masks token shapes", () => {
    const r = createSecretRedactor();
    const cases = [
      fake("sk-"),
      fake("ghp_", 30),
      fake("github_pat_", 30),
      fake("xoxb-", 20),
      fake("xapp-", 20),
      fake("glpat-", 24),
      "AKIA" + "FAKE".repeat(4),
      `eyJ${fake("", 10)}.${fake("", 10)}.${fake("", 10)}`,
      `pvk_${"0123456789abcdef"}_${"A1b2-C3_d".repeat(4)}${"x".repeat(7)}`,
    ];
    for (const c of cases) expect(r.redact(`before ${c} after`)).toBe(`before ${REDACTED} after`);
  });

  it("masks a credential proxy run token (#392), and nothing shorter or non-hex", () => {
    const r = createSecretRedactor();
    const token = `polvo-cred-${"0123456789abcdef".repeat(4)}`;
    expect(r.redact(`OPENROUTER_API_KEY=x ${token} y`)).toBe(`OPENROUTER_API_KEY=x ${REDACTED} y`);
    expect(r.redact(`"key":"${token}"`)).toBe(`"key":"${REDACTED}"`);
    expect(r.redact(`polvo-cred-${"0".repeat(63)}`)).toBe(`polvo-cred-${"0".repeat(63)}`);
    expect(r.redact("polvo-cred-a1b2c3d4e5f6a7b8")).toBe("polvo-cred-a1b2c3d4e5f6a7b8");
  });

  it("masks a credential proxy run token that touches a word character", () => {
    const r = createSecretRedactor();
    const token = `polvo-cred-${"0123456789abcdef".repeat(4)}`;
    expect(r.redact(`${token}_x`)).toBe(`${REDACTED}_x`);
    expect(r.redact(`x_${token}`)).toBe(`x_${REDACTED}`);
    expect(r.redact(`KEY=${token}Z`)).toBe(`KEY=${REDACTED}Z`);
    expect(r.redact(`a${token}0`)).toBe(`a${REDACTED}0`);
  });

  it("keeps labels and masks only the secret part of headers, URLs and key=value pairs", () => {
    const r = createSecretRedactor();
    const t = fake("", 24);
    expect(r.redact(`Authorization: Bearer ${t}`)).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(r.redact(`curl -H "authorization: token ${t}"`)).toBe(
      `curl -H "authorization: token ${REDACTED}"`,
    );
    expect(r.redact("postgres://app:fakepass123@db.invalid/x")).toBe(
      `postgres://app:${REDACTED}@db.invalid/x`,
    );
    expect(r.redact(`API_KEY=${t}`)).toBe(`API_KEY=${REDACTED}`);
    expect(r.redact(`"client_secret": "${t}"`)).toBe(`"client_secret": "${REDACTED}"`);
  });

  it("masks a PEM private key block, also a truncated one", () => {
    const r = createSecretRedactor();
    const body = "FAKEKEYMATERIAL".repeat(4);
    const pem = `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----`;
    expect(r.redact(`a ${pem} b`)).toBe(`a ${REDACTED} b`);
    expect(r.redact(`a -----BEGIN RSA PRIVATE KEY-----\n${body}`)).toBe(`a ${REDACTED}`);
  });

  it("masks a PGP private key block, also a truncated one, and leaves a public key block alone", () => {
    const r = createSecretRedactor();
    const body = `Version: FAKE\n\n${"FAKEPGPMATERIAL".repeat(4)}\n=FAKE`;
    const block = `-----BEGIN PGP PRIVATE KEY BLOCK-----\n${body}\n-----END PGP PRIVATE KEY BLOCK-----`;
    expect(r.redact(`a ${block} b`)).toBe(`a ${REDACTED} b`);
    expect(r.redact(`a -----BEGIN PGP PRIVATE KEY BLOCK-----\n${body}`)).toBe(`a ${REDACTED}`);
    const pub = `-----BEGIN PGP PUBLIC KEY BLOCK-----\n${body}\n-----END PGP PUBLIC KEY BLOCK-----`;
    expect(r.redact(`a ${pub} b`)).toBe(`a ${pub} b`);
  });

  it("leaves ordinary text alone", () => {
    const r = createSecretRedactor({ hostEnv: { HOME: "/home/x", LANG: "en_US.UTF-8" } });
    const text = "The run used 1200 tokens; max_tokens=4096. See https://example.com/docs?page=2";
    expect(r.redact(text)).toBe(text);
  });

  it("learns secret-looking values of the host env, including a URL password", () => {
    const r = createSecretRedactor({
      hostEnv: {
        PATH: "/usr/bin:/bin",
        NODE_ENV: "production",
        SOME_TOKEN: "fake-host-token-value",
        DATABASE_URL: "postgres://polvo:fakedbpassword@127.0.0.1:5432/polvo",
        SHORT: "abc",
      },
    });
    expect(r.redact("fake-host-token-value")).toBe(REDACTED);
    expect(r.redact("pw fakedbpassword")).toBe(`pw ${REDACTED}`);
    expect(r.redact("production")).toBe("production");
    expect(envSecrets({ PATH: "/a/b/c/d/e", TOKEN: "12345" })).toEqual([]);
  });

  it("does not mask the app's own addresses (a page's link in an approval)", () => {
    const r = createSecretRedactor({
      hostEnv: {
        POLVO_PAGES_URL: "http://localhost:4430",
        POLVO_PUBLIC_URL: "http://localhost:4410",
        POLVO_VOICE_URL: "https://voice.example.test",
        POLVO_HOST: "127.0.0.1",
      },
    });
    expect(r.redact("goes live at http://localhost:4430/home/hello/")).toBe("goes live at http://localhost:4430/home/hello/");
    expect(r.redact("voice at https://voice.example.test/v1")).toBe("voice at https://voice.example.test/v1");
  });

  it("refreshes .env values of a checkout and forgets them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "polvo-redact-"));
    try {
      await writeFile(
        join(dir, ".env"),
        "export A=fake-dotenv-a\nB='fake dotenv b'\nC=true\nD=1234\n# E=nope\n",
      );
      await mkdir(join(dir, "app"));
      await writeFile(join(dir, "app", ".env.local"), "F=fake-dotenv-f # comment\n");
      await mkdir(join(dir, "node_modules"));
      await writeFile(join(dir, "node_modules", ".env"), "G=fake-dotenv-g\n");
      const r = createSecretRedactor();
      await r.refreshDotenv(dir);
      expect(r.redact("fake-dotenv-a fake dotenv b fake-dotenv-f fake-dotenv-g true 1234")).toBe(
        `${REDACTED} ${REDACTED} ${REDACTED} fake-dotenv-g true 1234`,
      );
      r.forgetDotenv(dir);
      expect(r.redact("fake-dotenv-a")).toBe("fake-dotenv-a");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("parses dotenv lines", () => {
    expect(
      parseDotenv('A="quoted value x"\nB=plain-value # trailing\n  C = spaced-value\nnot a line'),
    ).toEqual(["quoted value x", "plain-value", "spaced-value"]);
  });

  it("keeps the values of known safe .env names, masks keys, passwords and URL passwords", async () => {
    const dir = await mkdtemp(join(tmpdir(), "polvo-redact-"));
    try {
      await writeFile(
        join(dir, ".env.example"),
        [
          "NODE_ENV=development",
          'export HOST="localhost"',
          "APP_ENV='production'",
          "LOG_LEVEL=verbose # comment",
          "AWS_REGION=eu-west-3",
          `API_KEY=${fake("fake-api-")}`,
          "DB_PASSWORD=fakedbpass",
          "DATABASE_URL=postgres://fakeuser:fakeurlpw@db.example.test/app",
          "VITE_HOST=http://fakehostuser:fakehostpw@localhost:5173",
          "npm_config__authToken=fakenpmtoken",
          "",
        ].join("\n"),
      );
      const r = createSecretRedactor();
      await r.refreshDotenv(dir);
      expect(r.redact("development localhost production verbose eu-west-3")).toBe(
        "development localhost production verbose eu-west-3",
      );
      expect(r.redact(`k ${fake("fake-api-")} p fakedbpass`)).toBe(`k ${REDACTED} p ${REDACTED}`);
      expect(r.redact("u fakeurlpw h fakehostpw t fakenpmtoken")).toBe(
        `u ${REDACTED} h ${REDACTED} t ${REDACTED}`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("parses safe .env names to no value, but a URL password under one still counts", () => {
    expect(
      parseDotenv('NODE_ENV=development\nexport PORT=808080\nTZ="America/Sao_Paulo"\nRAILS_ENV=staging'),
    ).toEqual([]);
    expect(parseDotenv("HOST=redis://:fakeredispw@cache.example.test:6379")).toEqual(["fakeredispw"]);
    expect(parseDotenv("HOST_KEY=fake-host-key\nMY_HOST=fake-my-host")).toEqual([
      "fake-host-key",
      "fake-my-host",
    ]);
  });

  it("redactJson walks values and keys, masks sensitive keys, survives cycles and errors", () => {
    const r = createSecretRedactor({ secrets: ["fake-json-secret"] });
    const cyclic: Record<string, unknown> = { a: "fake-json-secret" };
    cyclic.self = cyclic;
    const out = r.redactJson({
      nested: [{ text: "x fake-json-secret y" }],
      "fake-json-secret": 1,
      apiKey: "anything",
      password: "anything",
      tokens: 12,
      tokenizer: "kept",
      err: new Error("failed with fake-json-secret"),
      at: new Date(0),
      cyclic,
    });
    expect(out).toEqual({
      nested: [{ text: `x ${REDACTED} y` }],
      [REDACTED]: 1,
      apiKey: REDACTED,
      password: REDACTED,
      tokens: 12,
      tokenizer: "kept",
      err: { name: "Error", message: `failed with ${REDACTED}`, stack: expect.stringContaining(`failed with ${REDACTED}`) as unknown },
      at: "1970-01-01T00:00:00.000Z",
      cyclic: { a: REDACTED, self: "[circular]" },
    });
    expect(JSON.stringify(out)).not.toContain("fake-json-secret");
  });

  it("redactJson keeps an error's code, stack, details and cause, all redacted", () => {
    const r = createSecretRedactor({ secrets: ["fake-error-secret-1"] });
    const root = new Error("socket closed: fake-error-secret-1");
    const err = new EngineError("refused", "The push was refused (fake-error-secret-1).", { reason: "fake-error-secret-1", attempt: 2 }, { cause: root });
    const out = r.redactJson<unknown>({ err }) as { err: Record<string, unknown> };
    expect(out.err).toEqual({
      name: "EngineError",
      message: `The push was refused (${REDACTED}).`,
      code: "refused",
      stack: expect.any(String) as unknown,
      details: { reason: REDACTED, attempt: 2 },
      cause: { name: "Error", message: `socket closed: ${REDACTED}`, stack: expect.any(String) as unknown },
    });
    expect(out.err.stack).toContain(`EngineError: The push was refused (${REDACTED}).`);
    expect(JSON.stringify(out)).not.toContain("fake-error-secret-1");
  });

  it("redactJson masks a credential URL deep in a cause chain, and in every stack", () => {
    const r = createSecretRedactor();
    const url = "https://oauth2:" + fake("ghs_", 36) + "@github.com/o/r.git";
    const git = Object.assign(new Error(`git fetch ${url} failed`), { code: 128 });
    const mid = new Error("the mirror could not be updated", { cause: git });
    const top = new EngineError("workspace_unavailable", "The workspace is not available.", undefined, { cause: mid });
    const out = r.redactJson<unknown>({ err: top }) as { err: { cause: { cause: Record<string, unknown> } } };
    const inner = out.err.cause.cause;
    expect(inner.code).toBe(128);
    expect(inner.message).toContain("github.com/o/r.git");
    expect(JSON.stringify(out)).not.toContain(fake("ghs_", 36));
    expect(inner.message).toBe(`git fetch https://oauth2:${REDACTED}@github.com/o/r.git failed`);
  });

  it("redactJson stops at a cause cycle and drops a non-scalar code", () => {
    const r = createSecretRedactor();
    const a = new Error("a");
    const b = new Error("b", { cause: a });
    (a as { cause?: unknown }).cause = b;
    Object.assign(a, { code: { not: "a code" } });
    const out = r.redactJson<unknown>(a) as Record<string, unknown>;
    expect(out).not.toHaveProperty("code");
    expect((out.cause as Record<string, unknown>).cause).toBe("[circular]");
  });

  it("redactJson repeats a shared, non-circular value in full", () => {
    const r = createSecretRedactor();
    const d = new Date(0);
    expect(r.redactJson({ a: d, b: d })).toEqual({
      a: "1970-01-01T00:00:00.000Z",
      b: "1970-01-01T00:00:00.000Z",
    });
    const obj = { x: 1, y: "two" };
    expect(r.redactJson({ a: obj, b: obj })).toEqual({ a: obj, b: obj });
    const arr = [1, { z: 2 }];
    expect(r.redactJson({ a: arr, b: arr })).toEqual({ a: arr, b: arr });
  });

  it("redactError gives a one-line message and never the stack", () => {
    const r = createSecretRedactor({ secrets: ["fake-error-secret"] });
    const msg = r.redactError(new TypeError("bad fake-error-secret"));
    expect(msg).toBe(`TypeError: bad ${REDACTED}`);
    expect(r.redactError({ detail: "fake-error-secret" })).toBe(`{"detail":"${REDACTED}"}`);
  });
});

describe("isSensitivePath", () => {
  it.each([
    [".env", true],
    ["app/.env.local", true],
    ["certs/server.pem", true],
    ["tls.key", true],
    ["home/.ssh/config", true],
    ["id_ed25519", true],
    [".npmrc", true],
    ["gcloud/credentials.json", true],
    ["service-account-prod.json", true],
    ["src/credentials.ts", false],
    ["src/id_utils.ts", false],
    ["README.md", false],
    ["environment.ts", false],
  ])("%s -> %s", (path, sensitive) => {
    expect(isSensitivePath(path)).toBe(sensitive);
  });
});

describe("log sinks", () => {
  it("redactingLogger masks messages, fields and child bindings", () => {
    const lines: unknown[][] = [];
    const base: Logger = {
      debug: (...a) => void lines.push(a),
      info: (...a) => void lines.push(a),
      warn: (...a) => void lines.push(a),
      error: (...a) => void lines.push(a),
      child: () => base,
    };
    const r = createSecretRedactor({ secrets: ["fake-log-secret"] });
    const log = redactingLogger(base, r);
    log.info({ token: "fake-log-secret", note: "has fake-log-secret" }, "msg fake-log-secret");
    log.child({ bound: "fake-log-secret" }).warn("plain fake-log-secret");
    expect(JSON.stringify(lines)).not.toContain("fake-log-secret");
    expect(lines).toHaveLength(2);
  });

  it("pinoRedactHooks redacts every argument", () => {
    const r = createSecretRedactor({ secrets: ["fake-pino-secret"] });
    const seen: unknown[] = [];
    pinoRedactHooks(r).logMethod.call(
      null,
      [{ a: "fake-pino-secret" }, "m fake-pino-secret"],
      (...a) => {
        seen.push(...a);
      },
    );
    expect(seen).toEqual([{ a: REDACTED }, `m ${REDACTED}`]);
  });
});
