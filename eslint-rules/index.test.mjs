// The local lint rules (health design 4.3), under ESLint's RuleTester. Run by `lint:root`
// (it needs the installed eslint, which the script-tests CI job does not install).
import { describe, it } from "node:test";

import { RuleTester } from "eslint";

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
