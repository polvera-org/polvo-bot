// The local lint rules (health design 4.3), under ESLint's RuleTester. Run by `lint:root`
// (it needs the installed eslint, which the script-tests CI job does not install).
import { deepEqual, equal } from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint, RuleTester } from "eslint";
import tseslint from "typescript-eslint";

import config, { noSpawn, sandcrabBoundary } from "../eslint.config.js";
import polvo from "./index.js";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: "latest", sourceType: "module" } });
const { rules } = polvo;

tester.run("polvo/catch-policy", rules["catch-policy"], {
  valid: [
    // 1. logged: the error is used
    "try { a(); } catch (err) { log.warn({ err }, 'a failed'); }",
    "try { a(); } catch ({ message }) { report(message); }",
    "p.catch((err) => log.warn({ err }, 'p failed'));",
    "p.then(ok, (err) => record(err));",
    "p.catch(function (err) { return { ok: false, error: errorMessage(err) }; });",
    // 2. rethrown, also without using the error
    "try { a(); } catch { throw new Error('a failed'); }",
    "try { a(); } catch (err) { if (x) throw new WorkspaceError('io', 'no', { cause: err }); }",
    "p.catch(() => { throw new Error('no'); });",
    // 3. ignored with a reason: inside, on the first line, or above the statement
    "try { a(); } catch {\n  // ignore: not a URL, so there is no host to allow\n  fallback();\n}",
    "try { a(); } catch { /* ignore: best effort */ }",
    "try {\n  a();\n} catch { // ignore: absence probe\n  b();\n}",
    "// ignore: temp dir, swept at boot\ntry { a(); } catch {}",
    "await rm(tmp).catch(() => undefined); // ignore: temp dir, swept at boot",
    "// ignore: closing what is already closed\nawait close().catch(() => undefined);",
    "const v = await p.then(\n  (x) => x,\n  () => null, // ignore: a probe that may fail\n);",
    // not checked: a named handler, or another method
    "p.catch(onError);",
    "p.then(ok);",
    "p.finally(() => cleanup());",
  ],
  invalid: [
    { code: "try { a(); } catch (err) { fallback(); }", errors: [{ messageId: "swallowed" }] },
    { code: "try { a(); } catch { fallback(); }", errors: [{ messageId: "swallowed" }] },
    { code: "p.catch(() => undefined);", errors: [{ messageId: "swallowed" }] },
    { code: "p.catch((err) => null);", errors: [{ messageId: "swallowed" }] },
    { code: "p.then(ok, () => null);", errors: [{ messageId: "swallowed" }] },
    // a throw inside a nested function does not count
    { code: "try { a(); } catch { later(() => { throw new Error('x'); }); }", errors: [{ messageId: "swallowed" }] },
    // a comment that is not an `ignore:` reason does not count
    { code: "try { a(); } catch {\n  // nothing to do\n  fallback();\n}", errors: [{ messageId: "swallowed" }] },
    { code: "try { a(); } catch {\n  // ignore:\n  fallback();\n}", errors: [{ messageId: "swallowed" }] },
    // an `ignore:` two lines above is not the handler's
    { code: "// ignore: too far\n\ntry { a(); } catch { b(); }", errors: [{ messageId: "swallowed" }] },
  ],
});

tester.run("polvo/log-shape", rules["log-shape"], {
  valid: [
    "log.warn({ err, runId }, 'run directory cleanup failed: left for the sweep');",
    "this.log.info({ database: describeDb(cfg) }, 'database opened');",
    "req.log.error({ err: e }, 'unhandled error');",
    "log.info({ reason: 'budget' }, 'run stopped');",
    "log.debug(`a static template`);",
    "deps.logger.warn({ err }, 'x');",
    // not a logger
    "console.log(`value ${x}`);",
    "metrics.warn(`value ${x}`);",
    "log.child({ area: `x${y}` });",
  ],
  invalid: [
    { code: "log.info(`opened ${name}`);", errors: [{ messageId: "dynamicMessage" }] },
    { code: "logger.warn({ x }, 'failed for ' + id);", errors: [{ messageId: "dynamicMessage" }] },
    { code: "c.log.warn({ x }, `failed for ${id}`);", errors: [{ messageId: "dynamicMessage" }] },
    { code: "log.warn({ err: errorMessage(err) }, 'x');", errors: [{ messageId: "flattened" }] },
    { code: "log.warn({ err: String(err) }, 'x');", errors: [{ messageId: "flattened" }] },
    { code: "log.warn({ err: err.message }, 'x');", errors: [{ messageId: "flattened" }] },
    { code: "log.warn({ error: errText(e) }, 'x');", errors: [{ messageId: "flattened" }] },
    { code: "log.warn({ err: redactor.redactError(err) }, 'x');", errors: [{ messageId: "flattened" }] },
    {
      code: "log.warn({ reason: e instanceof Error ? e.message : String(e) }, 'x');",
      errors: [{ messageId: "flattened" }],
    },
    { code: "log.warn({ error: err }, 'x');", errors: [{ messageId: "useErr", data: { key: "error" } }] },
    { code: "log.warn({ error }, 'x');", errors: [{ messageId: "useErr", data: { key: "error" } }] },
    { code: "log.warn({ reason: cause }, 'x');", errors: [{ messageId: "useErr", data: { key: "reason" } }] },
  ],
});

tester.run("polvo/no-helper-copies", rules["no-helper-copies"], {
  valid: [
    "import { sleep, errorMessage } from '@polvo/base';",
    "export { errorMessage as errorText } from '@polvo/base';",
    "let sleep = 1;",
    "const hash = createHash('sha256'); hash.update(a); hash.update(b); const h = hash.digest('hex');",
    "const h = createHash('sha1').update(a).digest('hex');",
    "const h = createHash('sha256').update(a).digest('base64');",
    "new Promise((resolve) => setTimeout(() => resolve(1), 10));",
    "const m = a instanceof Error ? b.message : '';",
    "const m = e instanceof TypeError ? e.message : '';",
  ],
  invalid: [
    { code: "export const errorText = (e) => String(e);", errors: [{ messageId: "copy", data: { name: "errorText", use: "errorMessage from @polvo/base" } }] },
    { code: "function errorMessage(e) { return String(e); }", errors: [{ messageId: "copy" }] },
    { code: "const errText = (e) => String(e);", errors: [{ messageId: "copy" }] },
    { code: "const sleep = (ms) => new Promise((r) => setTimeout(r, ms));", errors: [{ messageId: "copy" }, { messageId: "sleep" }] },
    { code: "await new Promise((resolve) => { setTimeout(resolve, 5); });", errors: [{ messageId: "sleep" }] },
    { code: "function isRecord(v) { return typeof v === 'object'; }", errors: [{ messageId: "copy" }] },
    { code: "const isObject = (v) => typeof v === 'object';", errors: [{ messageId: "copy" }] },
    { code: "const sha256Hex = (s) => s;", errors: [{ messageId: "copy", data: { name: "sha256Hex", use: "sha256Hex from @polvo/base/node" } }] },
    { code: "const m = err instanceof Error ? err.message : String(err);", errors: [{ messageId: "messageOf" }] },
    { code: "const id = createHash('sha256').update(text).digest('hex');", errors: [{ messageId: "sha256" }] },
    { code: "const id = crypto.createHash('sha256').update(a).update(b).digest('hex');", errors: [{ messageId: "sha256" }] },
  ],
});

tester.run("polvo/no-process-env", rules["no-process-env"], {
  valid: ["const env = config.env;", "const p = process.cwd();", "const e = other.process.env;"],
  invalid: [
    { code: "const h = process.env.HOME;", errors: [{ messageId: "env" }] },
    { code: "const e = process.env;", errors: [{ messageId: "env" }] },
    { code: "const h = process['env'].HOME;", errors: [{ messageId: "env" }] },
    { code: "const h = globalThis.process.env.HOME;", errors: [{ messageId: "env" }] },
  ],
});

const SPAWN_OPTIONS = [{ modules: ["node:child_process", "child_process", "node:cluster", "execa"] }];
tester.run("polvo/no-spawn", rules["no-spawn"], {
  valid: [
    { code: "import { execCapture, runHarnessProcess } from '@polvo/kernel/harness';", options: SPAWN_OPTIONS },
    { code: "import { spawnHarness } from './local/index.js';", options: SPAWN_OPTIONS },
    // a name is never checked: what @polvo/kernel/harness does not export, the typecheck refuses
    { code: "import { spawnHarness } from '@polvo/kernel/harness';", options: SPAWN_OPTIONS },
    { code: "import { readFile } from 'node:fs';", options: SPAWN_OPTIONS },
    { code: "process.kill(pid, 0);", options: SPAWN_OPTIONS },
    { code: "child.kill('SIGKILL');", options: SPAWN_OPTIONS },
    // script text a child runs is not an import
    { code: "const s = \"require('node:child_process').spawnSync('x')\";", options: SPAWN_OPTIONS },
    { code: "export { NO_USERNS } from '@polvo/kernel/harness';", options: SPAWN_OPTIONS },
  ],
  invalid: [
    { code: "import { spawn } from 'node:child_process';", options: SPAWN_OPTIONS, errors: [{ messageId: "module" }] },
    { code: "import cp from 'child_process';", options: SPAWN_OPTIONS, errors: [{ messageId: "module" }] },
    { code: "import { execa } from 'execa';", options: SPAWN_OPTIONS, errors: [{ messageId: "module" }] },
    { code: "export { spawn } from 'node:child_process';", options: SPAWN_OPTIONS, errors: [{ messageId: "module" }] },
    { code: "export * from 'node:cluster';", options: SPAWN_OPTIONS, errors: [{ messageId: "module" }] },
    { code: "const cp = await import('node:child_process');", options: SPAWN_OPTIONS, errors: [{ messageId: "module" }] },
    { code: "const cp = require('child_process');", options: SPAWN_OPTIONS, errors: [{ messageId: "module" }] },
    { code: "process.kill(-pid, 'SIGTERM');", options: SPAWN_OPTIONS, errors: [{ messageId: "groupKill" }] },
    { code: "process.kill(-child.pid, 0);", options: SPAWN_OPTIONS, errors: [{ messageId: "groupKill" }] },
  ],
});

// A small engine: two groups that may import each other one way, one that stands alone.
const AREAS = [
  {
    root: "packages/engine/src",
    package: "@polvo/engine",
    groups: { safety: ["redact", "secrets"], core: ["runs", "sessions", "publish.ts"], product: ["proposals"], entry: ["index.ts"] },
    may: { safety: [], core: ["safety"], product: ["safety", "core"], entry: ["safety", "core", "product"] },
    alone: ["safety"],
    except: [{ from: "sessions/actions.ts", to: "proposals/service.ts", why: "until the port", until: "3D" }],
  },
];
const at = (file) => `packages/engine/src/${file}`;
const areaCase = (file, code, extra = {}) => ({ code, filename: at(file), options: AREAS, ...extra });
const edge = (data) => ({ messageId: "edge", data });
const areasTester = new RuleTester({ languageOptions: { parser: tseslint.parser, ecmaVersion: "latest", sourceType: "module" } });
areasTester.run("polvo/engine-areas", rules["engine-areas"], {
  valid: [
    // the same area, a nested file of it
    areaCase("runs/runner.ts", "import { x } from './limits.js';"),
    areaCase("runs/a/b.ts", "import { x } from '../limits.js';"),
    // another area of the same group (core is not `alone`)
    areaCase("runs/runner.ts", "import { s } from '../sessions/index.js';"),
    // a group its `may` lists
    areaCase("sessions/x.ts", "import { r } from '../redact/index.js';"),
    areaCase("proposals/x.ts", "import { s } from '../sessions/index.js';"),
    // a root file is its own area, in the group that names it
    areaCase("publish.ts", "import { s } from './sessions/index.js';"),
    areaCase("proposals/x.ts", "import { p } from '../publish.js';"),
    // the entry re-exports every area
    areaCase("index.ts", "export * from './proposals/index.js';"),
    // an exception: exactly this file to exactly this file
    areaCase("sessions/actions.ts", "import { createProposals } from '../proposals/service.js';"),
    // packages, node builtins and paths that leave the root are not areas
    areaCase("redact/x.ts", "import { z } from 'zod'; import { a } from '@polvo/kernel'; import { b } from 'node:fs';"),
    // a package whose name only starts like this one's
    areaCase("redact/x.ts", "import { a } from '@polvo/engine-extra';"),
    areaCase("redact/x.ts", "import { t } from '../../test/support.js';"),
    // a file outside the root is not checked, unclassified or not
    { code: "import { x } from '../proposals/index.js';", filename: "packages/kernel/src/zzz/x.ts", options: AREAS },
    // script text is not an import
    areaCase("sessions/x.ts", "const s = \"import('../proposals/index.js')\";"),
  ],
  invalid: [
    // the core into product: a value, a type-only import, a re-export, export *, import(), import("…").T
    {
      ...areaCase("sessions/x.ts", "import { createProposals } from '../proposals/service.js';"),
      errors: [edge({ fromGroup: "core", from: "sessions", toGroup: "product", to: "proposals", file: "sessions/x.ts", target: "proposals/service.ts" })],
    },
    { ...areaCase("runs/x.ts", "import type { Proposals } from '../proposals/index.js';"), errors: [{ messageId: "edge" }] },
    { ...areaCase("runs/x.ts", "export { publish } from '../proposals/publish.js';"), errors: [{ messageId: "edge" }] },
    { ...areaCase("runs/x.ts", "export * from '../proposals/index.js';"), errors: [{ messageId: "edge" }] },
    { ...areaCase("runs/x.ts", "const p = await import('../proposals/index.js');"), errors: [{ messageId: "edge" }] },
    { ...areaCase("runs/x.ts", "let p: import('../proposals/index.js').Proposals;"), errors: [{ messageId: "edge" }] },
    // an `alone` group: not even another area of its own group
    {
      ...areaCase("redact/x.ts", "import { s } from '../secrets/index.js';"),
      errors: [edge({ fromGroup: "safety", from: "redact", toGroup: "safety", to: "secrets", file: "redact/x.ts", target: "secrets/index.ts" })],
    },
    // a group its `may` does not list (safety imports nothing), and nobody imports the entry
    { ...areaCase("secrets/x.ts", "import { r } from '../runs/index.js';"), errors: [{ messageId: "edge" }] },
    { ...areaCase("runs/x.ts", "import { e } from '../index.js';"), errors: [{ messageId: "edge" }] },
    // an exception is one file to one file: another file of the area, or another target, is refused
    { ...areaCase("sessions/other.ts", "import { createProposals } from '../proposals/service.js';"), errors: [{ messageId: "edge" }] },
    { ...areaCase("sessions/actions.ts", "import { x } from '../proposals/index.js';"), errors: [{ messageId: "edge" }] },
    // an unclassified folder: every file of it, and every import of it
    { ...areaCase("zzz/x.ts", "export const x = 1;"), errors: [{ messageId: "unclassified", data: { area: "zzz" } }] },
    { ...areaCase("runs/x.ts", "import { z } from '../zzz/index.js';"), errors: [{ messageId: "unclassified", data: { area: "zzz" } }] },
    // so is a root file no group names
    { ...areaCase("stray.ts", "export const x = 1;"), errors: [{ messageId: "unclassified", data: { area: "stray.ts" } }] },
    // its own package by name: the entry, a subpath, a type, import(), from any area
    {
      ...areaCase("sessions/x.ts", "import { createProposals } from '@polvo/engine';"),
      errors: [{ messageId: "self", data: { file: "sessions/x.ts", spec: "@polvo/engine" } }],
    },
    { ...areaCase("redact/x.ts", "import type { T } from '@polvo/engine/testing';"), errors: [{ messageId: "self" }] },
    { ...areaCase("proposals/x.ts", "export * from '@polvo/engine';"), errors: [{ messageId: "self" }] },
    { ...areaCase("runs/x.ts", "const e = await import('@polvo/engine');"), errors: [{ messageId: "self" }] },
    { ...areaCase("runs/x.ts", "let p: import('@polvo/engine').Proposals;"), errors: [{ messageId: "self" }] },
  ],
});

// The rule through the repository's own blocks (eslint.config.js `noSpawn`), at real paths: what
// it catches where, and the files it leaves alone.
describe("polvo/no-spawn in eslint.config.js", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      { plugins: { polvo } },
      ...noSpawn,
    ],
  });
  const ruleIds = async (code, file) => {
    const [res] = await eslint.lintText(code, { filePath: `${root}${file}` });
    return res.messages.map((m) => m.ruleId);
  };
  const SPAWN = 'import { spawn } from "node:child_process";\nexport { spawn };\n';

  it("fails outside the local launcher", async () => {
    deepEqual(await ruleIds(SPAWN, "packages/engine/src/x.ts"), ["polvo/no-spawn"]);
    deepEqual(await ruleIds(SPAWN, "apps/api/src/x.ts"), ["polvo/no-spawn"]);
    // Off the legacy list since 2b: workspaces starts its git and file commands through the launcher.
    deepEqual(await ruleIds(SPAWN, "packages/workspaces/src/proc.ts"), ["polvo/no-spawn"]);
    // And since 2c: the engine's checks and sandbox slots go through it too.
    deepEqual(await ruleIds(SPAWN, "packages/engine/src/checks/index.ts"), ["polvo/no-spawn"]);
    deepEqual(await ruleIds(SPAWN, "packages/engine/src/sandbox/slot-copy.ts"), ["polvo/no-spawn"]);
    // And since 2d: the harness sign-in's terminal and its login-file copy.
    deepEqual(await ruleIds(SPAWN, "packages/engine/src/harness-login/session.ts"), ["polvo/no-spawn"]);
    deepEqual(await ruleIds(SPAWN, "packages/engine/src/harness-login/file.ts"), ["polvo/no-spawn"]);
    // And since 2e: the isolation self-test's probes. No file is left on the legacy list.
    deepEqual(await ruleIds(SPAWN, "packages/engine/src/isolation/probes.ts"), ["polvo/no-spawn"]);
    deepEqual(await ruleIds(SPAWN, "packages/engine/src/isolation/self-test.ts"), ["polvo/no-spawn"]);
  });

  it("has no legacy list (2f): one block, no names, and nothing in eslint.config.js turns it off", () => {
    deepEqual(noSpawn.length, 1);
    deepEqual(Object.keys(noSpawn[0].rules["polvo/no-spawn"][1]), ["modules"]);
    // The rule takes no names list any more (the legacy option until 2f).
    deepEqual(Object.keys(rules["no-spawn"].meta.schema[0].properties), ["modules"]);
    equal(rules["no-spawn"].meta.schema[0].additionalProperties, false);
    const off = config.filter((b) => {
      const level = b.rules?.["polvo/no-spawn"];
      return level !== undefined && (Array.isArray(level) ? level[0] : level) !== "error";
    });
    deepEqual(off, []);
  });

  it("passes in the local launcher and in tests", async () => {
    equal((await ruleIds(SPAWN, "packages/kernel/src/harness/local/x.ts")).includes("polvo/no-spawn"), false);
    equal((await ruleIds(SPAWN, "packages/engine/test/x.test.ts")).includes("polvo/no-spawn"), false);
    equal((await ruleIds(SPAWN, "packages/kernel/src/testing/x.ts")).includes("polvo/no-spawn"), false);
  });
});

// The Sandcrab SDK through the repository's own blocks (eslint.config.js `sandcrabBoundary`): only
// @polvo/launcher-sandcrab imports it; the kernel stays transport-neutral.
describe("the Sandcrab SDK boundary in eslint.config.js", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      { plugins: { "@typescript-eslint": tseslint.plugin } },
      ...sandcrabBoundary,
    ],
  });
  const ruleIds = async (code, file) => {
    const [res] = await eslint.lintText(code, { filePath: `${root}${file}` });
    return res.messages.map((m) => m.ruleId);
  };
  const RULE = "@typescript-eslint/no-restricted-imports";
  const SDK = 'import { connect } from "@sandcrab/sdk";\nexport { connect };\n';
  const SDK_TYPE = 'import type { Sandbox } from "@sandcrab/sdk";\nexport type { Sandbox };\n';
  const SDK_SUBPATH = 'import { x } from "@sandcrab/sdk/dist/exec.js";\nexport { x };\n';
  const INTERNAL = 'import { x } from "@polvo/kernel/src/index.js";\nexport { x };\n';

  it("fails outside the adapter package, in sources and tests, for values, types and subpaths", async () => {
    deepEqual(await ruleIds(SDK, "packages/kernel/src/harness/x.ts"), [RULE]);
    deepEqual(await ruleIds(SDK, "packages/kernel/test/x.test.ts"), [RULE]);
    deepEqual(await ruleIds(SDK, "packages/engine/src/x.ts"), [RULE]);
    deepEqual(await ruleIds(SDK, "apps/api/src/x.ts"), [RULE]);
    deepEqual(await ruleIds(SDK_TYPE, "packages/kernel/src/harness/x.ts"), [RULE]);
    deepEqual(await ruleIds(SDK_SUBPATH, "packages/engine/src/x.ts"), [RULE]);
  });

  it("passes in @polvo/launcher-sandcrab, which still may not reach into another package's src", async () => {
    deepEqual(await ruleIds(SDK, "packages/launcher-sandcrab/src/x.ts"), []);
    deepEqual(await ruleIds(SDK_TYPE, "packages/launcher-sandcrab/src/x.ts"), []);
    deepEqual(await ruleIds(SDK, "packages/launcher-sandcrab/test/x.test.ts"), []);
    deepEqual(await ruleIds(INTERNAL, "packages/launcher-sandcrab/src/x.ts"), [RULE]);
  });

  it("the web views' block restates the SDK ban", () => {
    const views = config.filter((b) => b.files?.includes("apps/web/src/routes/**/*.{ts,tsx}"));
    const patterns = views.flatMap((b) => b.rules?.[RULE]?.[1]?.patterns ?? []);
    equal(patterns.some((p) => p.group.includes("@sandcrab/*")), true);
  });
});
