// polvo's own settings are configuration, not secrets (issue #112). The workspace entrypoint sets
// POLVO_WORKSPACE=container, and the host-env source used to take that value as a secret: every
// "container" in run output became "[redacted]", and page_deploy refused any page with a Section
// (class `polvo-site-container`). These tests read deploy/workspace's entrypoint, Dockerfile ENV,
// compose files and env.example, so a new setting there needs a decision in POLVO_SETTINGS.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { REDACTED, createSecretRedactor, envSecrets } from "../../src/index.js";
import { POLVO_SETTINGS } from "../../src/redact/sources.js";

const DEPLOY = join(dirname(fileURLToPath(import.meta.url)), "../../../../deploy/workspace");
const read = (name: string) => readFileSync(join(DEPLOY, name), "utf8");

type Setting = { name: string; value: string | null; where: string };

/** `export A=b C=$d` lines of the entrypoint. A value that expands something is null. */
function entrypointExports(): Setting[] {
  const out: Setting[] = [];
  for (const line of read("entrypoint.sh").split("\n")) {
    const m = /^\s*export\s+(.*)$/.exec(line);
    if (!m?.[1]) continue;
    for (const word of m[1].split(/\s+/)) {
      const a = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(word);
      if (a?.[1] === undefined) continue;
      const value = a[2] ?? "";
      out.push({ name: a[1], value: value.includes("$") ? null : value, where: "entrypoint.sh" });
    }
  }
  return out;
}

/** The `workspace` service's `environment:` entries, `${X:-default}` taken as its default. */
function composeEnvironment(file: string): Setting[] {
  const out: Setting[] = [];
  let service = "";
  let inEnv = false;
  for (const line of read(file).split("\n")) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const s = /^ {2}([\w-]+):\s*$/.exec(line);
    if (s?.[1] !== undefined) service = s[1];
    if (/^ {0,4}\S/.test(line))
      inEnv = service === "workspace" && /^ {4}environment:\s*$/.test(line);
    const e = inEnv ? /^ {6}([A-Z][A-Z0-9_]*):\s*(.*)$/.exec(line) : null;
    if (e?.[1] === undefined) continue;
    let value = (e[2] ?? "").replace(/\s+#.*$/, "").replace(/^"(.*)"$/, "$1");
    for (let prev = ""; prev !== value; ) {
      prev = value;
      value = value.replace(/\$\{[A-Z_]+:?-([^${}]*)\}/, "$1");
    }
    out.push({ name: e[1], value: value.includes("$") ? null : value, where: file });
  }
  return out;
}

/**
 * The `ENV` instructions the Dockerfile's final stage runs with: its own and those of every stage
 * it is built `FROM`, as docker inherits them (`FROM base AS app` takes base's ENV). A stage the
 * final one does not descend from stays out (a build stage's `ENV CI=true` never reaches the API).
 * `\` continues a line; `NAME=value` pairs and the legacy `ENV NAME value` form are read. A value
 * that expands something is null.
 */
function dockerfileEnv(text: string = read("Dockerfile")): Setting[] {
  const instructions: string[] = [];
  let current: string | null = null;
  for (const line of text.split("\n")) {
    if (current === null && /^\s*(#.*)?$/.test(line)) continue;
    // A comment line inside a continued instruction is dropped by docker, so it is here too.
    if (current !== null && /^\s*#/.test(line)) continue;
    const continued = /\\\s*$/.test(line);
    const text = line.replace(/\\\s*$/, "").trim();
    current = current === null ? text : `${current} ${text}`;
    if (!continued) {
      instructions.push(current);
      current = null;
    }
  }
  if (current !== null) instructions.push(current);

  // `FROM [--flag=x ...] <image> [AS <name>]`; stage names are case-insensitive in docker.
  type Stage = { name: string | null; parent: string; body: string[] };
  const stages: Stage[] = [];
  for (const ins of instructions) {
    const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?\s*$/i.exec(ins);
    if (from?.[1] !== undefined)
      stages.push({
        name: from[2]?.toLowerCase() ?? null,
        parent: from[1].toLowerCase(),
        body: [],
      });
    else stages.at(-1)?.body.push(ins);
  }
  // From the final stage back through parents that name an earlier stage; an image ends it.
  const chain: Stage[] = [];
  for (let i = stages.length - 1; i >= 0; ) {
    const stage = stages[i];
    if (stage === undefined) break;
    chain.unshift(stage);
    i = stages.slice(0, i).findLastIndex((s) => s.name === stage.parent);
  }

  const out: Setting[] = [];
  const push = (name: string, raw: string) => {
    const value = raw.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
    out.push({ name, value: value.includes("$") ? null : value, where: "Dockerfile" });
  };
  for (const ins of chain.flatMap((s) => s.body)) {
    const m = /^ENV\s+(.*)$/i.exec(ins);
    if (!m?.[1]) continue;
    const rest = m[1];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest)) {
      for (const p of rest.matchAll(/([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S*)/g))
        if (p[1] !== undefined) push(p[1], p[2] ?? "");
    } else {
      const legacy = /^([A-Za-z_][A-Za-z0-9_]*)\s+(.*)$/.exec(rest);
      if (legacy?.[1] !== undefined) push(legacy[1], (legacy[2] ?? "").trim());
    }
  }
  return out;
}

/** `NAME=value` and `#NAME=value` lines of env.example. A `<placeholder>` value is null. */
function envExample(): Setting[] {
  const out: Setting[] = [];
  for (const line of read("env.example").split("\n")) {
    const m = /^#?([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m?.[1] === undefined) continue;
    const value = m[2] ?? "";
    out.push({ name: m[1], value: value.includes("<") ? null : value, where: "env.example" });
  }
  return out;
}

const deploySettings = (): Setting[] => [
  ...entrypointExports(),
  ...dockerfileEnv(),
  ...composeEnvironment("compose.yaml"),
  ...composeEnvironment("compose.sandcrab.yaml"),
  ...composeEnvironment("compose.dev.yaml"),
  ...envExample(),
];

describe("polvo's own settings and the redactor", () => {
  it("keeps a page with a Section intact in the workspace container, masks real secrets", () => {
    const apiKey = "sk-or-FAKE0FAKE0FAKE0FAKE0";
    const r = createSecretRedactor({
      hostEnv: {
        POLVO_WORKSPACE: "container",
        POLVO_OPENROUTER_API_KEY: apiKey,
        DATABASE_URL: "postgres://polvo:fakedbpass0@db:5432/polvo",
        POLVO_PUBLIC_URL: "https://owner:fakeurlpass0@polvo.example.test",
      },
    });
    const html = '<section class="polvo-site-container"><h1>Hello</h1></section>';
    const css = ".polvo-site-container{max-width:72rem;margin:0 auto}";
    expect(r.redact(html)).toBe(html);
    expect(r.redact(css)).toBe(css);
    expect(r.redact("the workspace container started")).toBe("the workspace container started");

    expect(r.redact(`key ${apiKey}`)).toBe(`key ${REDACTED}`);
    expect(r.redact("pw fakedbpass0")).toBe(`pw ${REDACTED}`);
    // A plain setting's value is not masked, but a password inside its URL still is.
    expect(r.redact("pw fakeurlpass0")).toBe(`pw ${REDACTED}`);
  });

  it("finds the settings it checks in the deploy files", () => {
    const names = new Set(deploySettings().map((s) => s.name));
    const expected = ["POLVO_WORKSPACE", "POLVO_DATA_DIR", "POLVO_ISOLATION", "POLVO_AGENT_POOL"];
    for (const n of [...expected, "BETTER_AUTH_SECRET"]) expect(names, n).toContain(n);
    expect(entrypointExports()).toContainEqual({
      name: "POLVO_WORKSPACE",
      value: "container",
      where: "entrypoint.sh",
    });
    // The image's ENV block, read across its `\` continuations; a build stage's ENV is not.
    const image = dockerfileEnv();
    expect(image).toContainEqual({
      name: "POLVO_WEB_DIST",
      value: "/opt/polvo/current/apps/web/dist",
      where: "Dockerfile",
    });
    expect(image).toContainEqual({
      name: "POLVO_DATA_DIR",
      value: "/var/lib/polvo",
      where: "Dockerfile",
    });
    expect(image.map((s) => s.name)).not.toContain("CI");
  });

  it("reads the image's ENV along the final stage's FROM chain, as docker inherits it", () => {
    const dockerfile = [
      "ARG IMG=debian:bookworm-slim",
      "FROM --platform=$BUILDPLATFORM node:26 AS build",
      "ENV CI=true",
      "FROM ${IMG} AS Base",
      "ENV ROOT_ONE=a \\",
      "    ROOT_TWO=b",
      "FROM base AS mid",
      "ENV MID=c",
      "FROM node:26 AS other",
      "ENV OTHER=x",
      "FROM mid AS app",
      "ENV APP d",
    ].join("\n");
    expect(dockerfileEnv(dockerfile).map((s) => `${s.name}=${s.value}`)).toEqual([
      "ROOT_ONE=a",
      "ROOT_TWO=b",
      "MID=c",
      "APP=d",
    ]);
  });

  it("masks a database URL under POLVO_DB as a whole, not only its password", () => {
    // A raw '#' in the password cuts WHATWG URL parsing short, so urlParts alone would miss it.
    const url = "postgres://polvo:fake#db/pass0@db:5432/polvo";
    expect(envSecrets({ POLVO_DB: url })).toContain(url);
    const clean = "postgres://polvo:fakedbpass0@db:5432/polvo";
    expect(envSecrets({ POLVO_DB: clean })).toContain(clean);
    expect(createSecretRedactor({ hostEnv: { POLVO_DB: url } }).redact(`db ${url}`)).toBe(
      `db ${REDACTED}`,
    );
  });

  it("has a decision for every setting the deploy files set", () => {
    const missing = deploySettings()
      .filter((s) => !(s.name in POLVO_SETTINGS))
      // A system name (HOME, USER, TMPDIR, NODE_ENV) is never secret by its own list.
      .filter((s) => envSecrets({ [s.name]: "a-plain-looking-value" }).length > 0)
      .map((s) => `${s.where}: ${s.name}`);
    expect(missing).toEqual([]);
  });

  it("never masks a literal value the deploy files give a plain setting", () => {
    const masked = deploySettings()
      .filter((s) => s.value !== null && s.value !== "" && POLVO_SETTINGS[s.name] !== "secret")
      .filter((s) => envSecrets({ [s.name]: s.value ?? "" }).length > 0)
      .map((s) => `${s.where}: ${s.name}=${s.value}`);
    expect(masked).toEqual([]);
  });

  it("still masks the value of every secret setting", () => {
    const leaked = Object.entries(POLVO_SETTINGS)
      .filter(([, kind]) => kind === "secret")
      .map(([name]) => [name, `fake-${name.toLowerCase()}`] as const)
      .filter(([name, fake]) => !envSecrets({ [name]: fake }).includes(fake))
      .map(([name]) => name);
    expect(leaked).toEqual([]);
  });
});
