# Health pass: design

Step `design` of [health.flow.yaml](health.flow.yaml). Read from `origin/dev` @3fb23aa on
2026-11-25. This is the contract for the implement steps. Where it says "decision", do not reopen it
in an implement step; raise it with Nova instead.

Rules that hold for every step:

- Behaviour stays the same unless this doc or the step's title says otherwise. Public package entries
  (`@polvo/<pkg>` index exports) stay. When a file is split, the old path re-exports what it used to
  export.
- A step edits only the files it owns (section 7). If it needs a change elsewhere, it writes the
  need into its hand-off note for Nova. It does not make the edit.
- No new dependencies except `@polvo/base`, which `foundation` adds everywhere it is needed.
  `pnpm-lock.yaml` and every `package.json` belong to `foundation`.
- Checks run on the VPS through `polvo-checks`, for changed packages only, on both DB backends where
  `@polvo/db` or a DB test is touched. Never on the Mac.

---

## 1. Config: one parser, typed slices

### 1.1 Today

`apps/api/src/config.ts` (`loadConfig`) validates most variables. Then `compose()` passes the raw env
on: `engineConfigFromEnv` parses it again, `sidePorts` parses the ports, `loopbackGitBaseFromEnv`
parses the git base, `kernelEnv` copies raw values to plugins, and `checkTimeoutFromEnv` and
`sandboxConcurrency` fall back to `process.env`. The two parsers disagree:

| Variable | API (`loadConfig`) | Elsewhere | Effect today |
| --- | --- | --- | --- |
| `POLVO_ISOLATION` | trimmed; unset, empty or `users` gives users; `none` needs the ack; anything else is a problem | engine `=== "none"` with no trim; ops CLI trims; plugins `=== "none"`; github plugin keeps the raw string | compose overrides the engine's value, so only the CLI and plugins can drift |
| `POLVO_EGRESS_ALLOW` | split on `,` only, not normalized | engine splits on `[\s,]+` and normalizes | `"a.com b.com"` becomes one entry, and `egressPolicy` then drops it silently |
| `POLVO_MAX_RUNS` | integer 1..64, otherwise a problem | engine clamps to 64, falls back to 4 | the API rule wins through `over`; the engine parser is dead weight |
| `POLVO_DATA_DIR` | raw path | compose uses `realpathSync` for the engine and workspaces | `deps.config.dataDir` (purge, harness-user) is the raw path while the engine uses the real one |
| `POLVO_GITHUB_GIT_BASE` | not read | engine trims; workspaces trims, strips trailing `/` and checks loopback plus `NODE_ENV`; plugins get the raw value | three spellings of one base. `workspaces.ts` reads `process.env.NODE_ENV` |
| `POLVO_UNTRUSTED_POOL` | format checked (`^\d+-\d+$`, overlap), then discarded | engine `parseUidPool` (spaces allowed, first ≥ 1) throws a plain `Error` inside compose | a bad value exits with code 3 ("could not start") instead of 2 (config) |
| DB in `bin/polvo.mjs` | n/a | `.env` is loaded only when neither `POLVO_DB` nor `DATABASE_URL` is set | with `DATABASE_URL` in the shell, the CLI also loses `POLVO_DATA_DIR`, `CREDENTIALS_MASTER_KEY` and the rest of `.env` |

### 1.2 Decision

`loadConfig(env)` is the only parser of the server's environment. It returns `ApiConfig`, which now
holds every value compose needs. Packages get typed slices built from `ApiConfig` and never see a raw
env. There is one exception: the plugin seam, `HostContext.env`, stays a string map because it is the
kernel's published plugin contract. Compose now builds that map from `ApiConfig`, so every value in
it is already canonical.

Layout (`apps/api/src/config.ts` stays the entry; tests import `../src/config.js`):

```
apps/api/src/config.ts            loadConfig, ApiConfig, ConfigError, re-exports below   (≲300 lines)
apps/api/src/config/read.ts       createReader(env, problems, warnings): str/int/flag/list/url/uidRange
apps/api/src/config/isolation.ts  isolationFrom, isolationOf (lenient, for the CLI), isWorkspaceContainer,
                                  UNSAFE_NO_ISOLATION, requireIsolationFrom
apps/api/src/config/network.ts    trustedProxyFrom, allowedHostsFrom, egressAllowFrom, sidePortsFrom
apps/api/src/config/engine.ts     engineSettingsFrom(reader) + engineConfigOf(config, dataDir, over)
apps/api/src/config/plugins.ts    pluginHostEnv(config, o) (replaces compose's kernelEnv/withInstalledBins)
apps/api/src/config/vapid.ts      vapidFrom, vapidFromEnv
```

`read.ts` is the one place that turns a string into a value:

```ts
export interface Reader {
  str(name: string): string | null;                       // trimmed, "" → null
  int(name: string, def: number, min: number, max: number): number;   // bad → problem, def
  intOr(name: string, def: number | undefined, min: number): number | undefined; // bad → warning, def
  flag(name: string): boolean;                            // "1" true, unset/"0" false, else problem
  list(name: string, sep?: RegExp): string[];             // default /[\s,]+/, empty items dropped
  url(name: string, protocols: string[]): string | null;  // trailing "/" stripped; bad → problem
  uidRange(name: string): UidRange | null;                // see below
}
export type UidRange = { first: number; last: number };
export function createReader(env: Env, problems: string[], warnings: string[]): Reader;
```

`uidRange` accepts `first-last` with optional spaces around both numbers and the dash. That is the
union of both current grammars. It requires `1 ≤ first ≤ last`. The one tightening: `0-…` was
accepted for `POLVO_AGENT_POOL` and would make root a run user. It is now a problem.

### 1.3 New `ApiConfig` fields

Existing fields keep their names and meanings.

```ts
ports: { mcp: number; pages: number; egress: number };   // POLVO_MCP_PORT/PAGES_PORT/EGRESS_PORT (0..65535)
untrustedPool: UidRange | null;                            // POLVO_UNTRUSTED_POOL
workspaceContainer: boolean;                               // POLVO_WORKSPACE=container
github: {
  apiBase: string | null;          // POLVO_GITHUB_API_BASE, http(s) URL, no trailing "/"
  gitBase: string | null;          // POLVO_GITHUB_GIT_BASE, same
  loopbackGitBase: string | null;  // gitBase when !production && isLoopbackHttpUrl(gitBase), else null
};
engine: EngineHostSettings;        // see 1.4
harness: {
  claudeBin: string | null;        // POLVO_CLAUDE_BIN
  cursorBin: string | null;        // POLVO_CURSOR_BIN
  buildPath: string[] | null;      // POLVO_BUILD_PATH split on path.delimiter; null = derive
  sandboxDomains: string | null;   // POLVO_SANDBOX_DOMAINS, passed through as written (the plugin parses it)
};
slackApiBase: string | null;       // POLVO_SLACK_API_BASE
pluginStrict: boolean;             // POLVO_PLUGIN_STRICT=1
hostEnv: { home: string | null; user: string | null; path: string | null }; // HOME, USER, PATH
warnings: string[];                // boot warnings; compose logs each once at warn
```

`agentPool` becomes `UidRange | null`, which has the same shape.

### 1.4 Engine slice

`packages/engine/src/core/context.ts`:

- Delete `engineConfigFromEnv`, `parseUidPool`, `autonomyOffFrom`, `computerOnFrom`,
  `minFreeGbFrom` and `isWorkspaceContainer`. Their parsing moves to `apps/api/src/config/engine.ts`
  and `isolation.ts`, with the same accepted values, and their unit tests move to
  `apps/api/test/config-engine.test.ts`.
- Keep `DEFAULT_ENGINE_CONFIG`, `DEFAULT_MIN_FREE_GB` and the `EngineConfig` type. Add
  `checkTimeoutMs?: number` and `sandboxConcurrency?: number` to `EngineConfig`.
- Export `type EngineHostSettings = Pick<EngineConfig, "autonomyOff" | "computerOn" | "minFreeGb" |
  "modelProxyOff" | "modelProxyPort" | "sandboxRegistry" | "checkTimeoutMs" | "sandboxConcurrency">`.
- `packages/engine/src/checks/index.ts`: delete `checkTimeoutFromEnv`. The timeout is
  `d.timeoutMs ?? config.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS`.
- `packages/engine/src/sandbox/index.ts`: the signature becomes
  `sandboxConcurrency(configured: number | undefined, memory = memoryLimit)`, with no
  `process.env`. The caller passes `config.sandboxConcurrency`.
- `packages/engine/src/egress/policy.ts`: delete `egressAllowFromEnv` and `EGRESS_ALLOW_ENV`. Export
  `normalizeHostPattern` (today's private `normalizePattern`) for the API's config.
- Engine tests that built a config through `engineConfigFromEnv` use
  `{ ...DEFAULT_ENGINE_CONFIG, dataDir, ...over }`.

`apps/api/src/config/engine.ts`:

```ts
export function engineSettingsFrom(r: Reader): EngineHostSettings;     // called by loadConfig
export function engineConfigOf(c: ApiConfig, dataDir: string, over: Partial<EngineConfig> = {}): EngineConfig {
  return {
    ...DEFAULT_ENGINE_CONFIG,
    ...c.engine,
    dataDir,
    isolation: c.isolation,
    workspaceContainer: c.workspaceContainer,
    maxRuns: c.maxRuns,
    mcpPort: c.ports.mcp,
    egressAllow: c.egressAllow,
    toolTimeoutMs: TOOL_TIMEOUT_MS,            // moved from compose
    harnessUser: c.isolation === "none" ? c.hostEnv.user : null,
    githubGitBase: c.github.gitBase,
    githubApiBase: c.github.apiBase,
    untrustedPool: c.untrustedPool,
    agentPool: c.agentPool,
    testPgUrl: c.testPgUrl ?? null,
    ...over,
  };
}
```

Accepted values do not change: `POLVO_AUTONOMY` is off unless unset, empty or `on`. `POLVO_COMPUTER`
is on only for `on`. `POLVO_MODEL_PROXY=off` turns the proxy off. `POLVO_SANDBOX_REGISTRY` is split on
`[\s,]+` with default `registry.npmjs.org`.

The variables that are lenient today stay lenient. A bad value gives a warning and the default, not a
problem: `POLVO_MODEL_PROXY_PORT`, `POLVO_SANDBOX_CONCURRENCY`, `POLVO_CHECK_TIMEOUT_MS`.

These crash compose today and become problems (exit 2 instead of 3; either way the API refuses to
start): `POLVO_MIN_FREE_GB`, the side ports and `POLVO_UNTRUSTED_POOL`.

### 1.5 Exact fixes for the drifted variables

| Variable | Fix |
| --- | --- |
| `POLVO_ISOLATION` | `isolationFrom` in `config/isolation.ts` stays the server's rule, unchanged. `isolationOf(raw)` (trim, `"none"` gives none, else users) serves the ops CLI's `verify`, which reads a partial env and must not fail on a missing ack. The engine and plugins never parse it: the engine gets `config.isolation`, and plugins get `POLVO_ISOLATION` from `pluginHostEnv`, always exactly `users` or `none` |
| `POLVO_EGRESS_ALLOW` | `egressAllowFrom(r)`: split on `[\s,]+` (both current separators), normalize each entry with `normalizeHostPattern`. An invalid entry is dropped with a warning: `POLVO_EGRESS_ALLOW holds "x", which is not a host name; it is ignored.` It was dropped silently before, so this is not a problem |
| `POLVO_MAX_RUNS` | API rule only (1..64). The engine parser is deleted |
| `POLVO_DATA_DIR` | Still required by `loadConfig`. `compose` does `mkdirSync` plus `realpathSync` once, then `config = { ...config, dataDir }` **before** anything else reads it. `deps.config`, the engine, workspaces, purge and harness-user all see the real path. The SQLite default dir (`dbConfigFrom`) is unchanged |
| `POLVO_GITHUB_GIT_BASE`, `POLVO_GITHUB_API_BASE` | `r.url(name, ["http:", "https:"])`: trimmed, trailing `/` stripped, an unparsable value is a problem. Only dev and test setups set them. `github.loopbackGitBase` holds the dev-only rule (`!production && isLoopbackHttpUrl`). Compose passes `allowLoopbackHttp: { base }` only when it is set. `packages/workspaces`: delete `loopbackGitBaseFromEnv` and the `process.env.NODE_ENV` read in `workspaces.ts`; keep the `isLoopbackHttpUrl` check on the option. Plugins get the canonical (slash-stripped) values |
| `POLVO_UNTRUSTED_POOL` | `r.uidRange`, stored in `config.untrustedPool`. Same overlap check against `agentPool`. The reserved-uid check (`POLVO_HARNESS_CHECK_UID`, `POLVO_HARNESS_LOGIN_UID`) uses the parsed ranges instead of a second regex on the raw strings |
| DB in `apps/api/bin/polvo.mjs` | Always read `.env` when it exists, with `util.parseEnv(readFileSync(envFile, "utf8"))`. Set each entry only when the variable is unset in `process.env`. Treat the DB pair as one setting: if the shell set `POLVO_DB` or `DATABASE_URL`, take neither from the file. The caller's database wins as a whole, and "Set POLVO_DB or DATABASE_URL, not both" cannot be triggered by mixing sources. Every other value now comes from `.env`. Test this in `apps/api/test/polvo-bin.test.ts` (spawn the bin with `dist` stubbed, or factor the merge into `src/ops/env-file.ts` and unit-test that; prefer the second) |

### 1.6 How compose wires it

```ts
export async function compose(config: ApiConfig, opts: ComposeOptions = {}) {
  const hostEnv = opts.env ?? process.env;   // ONLY for the redactor's host-env secrets and implicitSqliteWarning's PG_* hints
  mkdirSync(config.dataDir, { recursive: true });
  config = { ...config, dataDir: realpathSync(config.dataDir) };
  const redactor = createSecretRedactor({ hostEnv });
  ...
  for (const w of config.warnings) log.warn({ warning: w }, "configuration warning");
  const workspaces = createWorkspaces({ dataDir: config.dataDir, ...,
    ...(config.github.loopbackGitBase ? { allowLoopbackHttp: { base: config.github.loopbackGitBase } } : {}) });
  const engineConfig = engineConfigOf(config, config.dataDir, opts.engine);
  const buildPath = harnessBuildPath(config, config.dataDir);         // reads config.harness.buildPath, config.hostEnv.path
  kernel = createKernel({ ..., env: pluginHostEnv(config, { buildPath, installer: managedHarness ? harnessInstaller : null }),
                          strictPlugins: config.pluginStrict });
  routerCfg = { apiKey: config.openrouterApiKey, primary: config.routerModel ?? undefined, fallback: config.routerFallback ?? undefined }
}
```

- `ComposeOptions.env` stays, documented as "host env for the redactor only". Tests still pass it.
- `harnessesForProbe` (`apps/api/src/plugins/registry.ts`) takes
  `{ claudeBin, cursorBin, searchPath, devLogin, buildPath }` instead of `env`.
- `pluginHostEnv` emits exactly the keys `kernelEnv` emits today: `POLVO_ISOLATION`, `HOME`, `USER`,
  `PATH`, `POLVO_BUILD_PATH`, the passthrough keys when set, and `POLVO_GITHUB_MARK_KEY`. The values
  now come from `config`. The installed-bin fallback (`withInstalledBins`) moves inside it. No plugin
  file changes in the `config` step.
- `apps/api/src/settings/folders.ts` (owned by `workspaces`, section 7) stops reading
  `process.env.HOME`/`PATH`. It gets `deps.config.hostEnv` through its caller.

### 1.7 Env reads that stay, and why

| Where | Why it stays |
| --- | --- |
| `apps/api/src/main.ts` (`env = process.env` default) | The process entry. It hands env to `loadConfig` and to `compose` for the redactor |
| `apps/api/bin/polvo.mjs`, `apps/api/src/ops/cli.ts` | An ops CLI run by hand with a partial env. It reads only what each command needs, through the same parsers (`dbConfigFrom`, `vapidFromEnv`, `isolationOf`, `isWorkspaceContainer`, `masterKeyFromEnv`) |
| `packages/db/src/cli.ts` | A dev migration bin. The `db` step switches it to `dbConfigFrom(process.env)` so `POLVO_DB` works too |
| `compose`'s `hostEnv` → `createSecretRedactor({ hostEnv })`, `implicitSqliteWarning(hostEnv, …)` | The redactor must know every secret value in the host env, and the warning looks for `PG*` hints. Both need the raw map by design |
| `packages/kernel/src/testing/**`, `packages/plugins/*/src/testing/**`, vite configs, `scripts/**` | Test, build and dev tooling, not server code |

Guard: the `foundation` lint plugin (section 4.3) gets one more rule, `polvo/no-process-env`. It
reports `process.env` in `packages/*/src/**` (except `testing/**`) and in `apps/api/src/**` except
`main.ts` and `ops/cli.ts`. Each owning step clears its own reports, and `gate` makes the rule an
error.

---

## 2. Error base: `CodedError`

### 2.1 Where it lives: a new leaf package `@polvo/base`

The helpers and the error base must be importable by `kernel`, `db`, `shared` and `router`, which
today import nothing of ours. Putting them in `shared` would make `kernel` and `db` depend on the zod
DTO contract, and `kernel`'s rule ("imports nothing of ours") exists so a plugin author gets one
small dependency. **Decision:** a new zero-dependency package `packages/base` (`@polvo/base`). Copy
the build setup from `packages/router` (`package.json` scripts, `tsconfig.json`,
`tsconfig.build.json`, `vitest.config.ts`, `README.md`). It has two entries:

```json
"exports": {
  ".":      { "types": "./dist/index.d.ts", "default": "./dist/index.js" },
  "./node": { "types": "./dist/node.d.ts",  "default": "./dist/node.js" }
}
```

- `.` is isomorphic (no `node:` imports), so `shared`, and through it `apps/web`, can use it.
- `./node` is node-only (`node:fs`, `node:crypto`).
- The import rule becomes: "`base` imports nothing. `kernel` imports `base` only. `shared` and
  `router` import `zod` and `base`." Rosetta updates `docs/architecture.md`; `foundation` updates
  `packages/kernel/README.md`'s one line.

### 2.2 The class

`packages/base/src/errors.ts`:

```ts
export interface CodedErrorOptions<D> {
  cause?: unknown;
  details?: D;
}

/** An error with a stable `code` callers branch on, a message for a person, an optional cause and details. */
export class CodedError<
  Code extends string = string,
  Details extends Record<string, unknown> | undefined = Record<string, unknown> | undefined,
> extends Error {
  readonly code: Code;
  readonly details: Details;
  constructor(code: Code, message: string, options: CodedErrorOptions<Details> = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "CodedError";          // every subclass sets its own literal name (credential mapping reads names)
    this.code = code;
    this.details = options.details as Details;
  }
}

export const isCodedError = <C extends string>(err: unknown, code?: C): err is CodedError<C> =>
  err instanceof CodedError && (code === undefined || err.code === code);
```

### 2.3 Adoption (no break in `instanceof`, codes or HTTP mapping)

Each class keeps its name, its constructor's first arguments and its extra fields. It gains a
trailing `options` argument and the base's `cause`:

| Class | New shape | Kept for compatibility |
| --- | --- | --- |
| `KernelError` (`kernel/src/errors.ts`) | `extends CodedError<KernelErrorCode>`; `(code, message, options?)` | subclasses `ServiceTaken`, `ServiceMissing`, `PluginConfigError` unchanged; `errorMessage` re-exported from `@polvo/base` |
| `EngineError` (`engine/src/core/errors.ts`) | `extends CodedError<EngineErrorCode>`; `(code, message, detail?, options?: { cause })`; stores `detail` in `details` | `get detail()` returns `this.details` (`toApiError` reads `err.detail`) |
| `WorkspaceError` | `extends CodedError<WorkspaceErrorCode>`; `(code, message, options?)` | `isWorkspaceError` |
| `PagesError` | `extends CodedError<PagesErrorCode>`; `(code, message, options?)` | `status` |
| `AutomationError` | `extends CodedError<AutomationErrorCode>`; `(code, message, issues = [], options?)` | `issues`; `errorText` becomes a re-export of `errorMessage` |
| `ApiError` (`apps/api/src/http/errors.ts`) | `extends CodedError<ErrorCode, …>`; `(code, message, details?, status?, options?)` | `details: unknown`, `status`, `statusCode` getter. Its `details` type is `unknown`, so declare `override readonly details: unknown` (the generic `Details` is `undefined`) |
| `ConfigError` | `extends CodedError<"config">`; `problems` kept | (owned by `api`) |
| `DbError` (new, `db/src/errors.ts`) | `extends CodedError<DbErrorCode>`; codes `config`, `locked`, `lock_invalid`, `migration`, `backup`, `space_not_found`, `settings_transfer`, `unsupported`, `invalid` | the existing `SpaceNotFoundError`, `DatabaseLockedError`, `LockFileInvalidError`, `SettingsTransferError`, `SpaceMigrationError` and `SqliteBackupError` become subclasses of `DbError` with the same names and fields (owned by `db`) |
| Others: `SlotError`, `HarnessLoginError`, credential errors (`engine/src/secrets/errors.ts`), `GithubError`, `SlackApiError`, `ClientError`, `BlockedUrlError`, `ChatStoreError`, `PathUncheckedError`, `TemplateError`, `FsafeError`, `SiteError` | `extends CodedError<…>` where they have or need a code; names unchanged | owned by the step of their package |

The HTTP mapping is unchanged: `toApiError` keeps its branches and tables. The credential errors are
still matched by `err.name`, so their names must not change. The one addition is in the `api` step:
when the 500 path logs, it logs `{ err }` (the Error) instead of `{ code, msg }`.

**Wrapping rule:** when code catches an error and throws its own, it passes the original:
`throw new EngineError("refused", redactor.redact(msg), { code: err.code }, { cause: err })`. The
`cause` never reaches a response body, because `errorBody` uses only code, message and details. It
does reach logs (section 3), through the redactor.

---

## 3. Logging rules

### 3.1 The redactor must keep an Error whole

Today `packages/engine/src/redact/redactor.ts`'s `walk` reduces an Error to `{ name, message }`. A
logged `{ err }` loses its stack, code and cause, which is why code logs `err.message` strings by hand.
**Decision (`foundation`):** `walk` keeps the useful parts, all redacted:

```ts
if (value instanceof Error) {
  const out: Record<string, unknown> = { name: value.name, message: redact(value.message) };
  const code = (value as { code?: unknown }).code;
  if (typeof code === "string" || typeof code === "number") out.code = code;
  if (value.stack) out.stack = redact(value.stack);
  const details = (value as { details?: unknown }).details;
  if (details !== undefined) out.details = walk(details, seen);
  if (value.cause !== undefined) out.cause = walk(value.cause, seen);
  return out;
}
```

`seen` already stops cycles. Plugin loggers, engine loggers and `req.log` are all children of the API
logger, so every line passes through this. Add tests in `packages/engine/test/redact/`: a secret in
the message, in the stack and in the cause is redacted, and `code`, `details` and `cause` survive.

### 3.2 Field and message rules

1. **`err` is always the thrown value itself**: `log.warn({ err, runId }, "…")`. Never
   `err: errorMessage(err)`, `err: String(err)`, `err: e instanceof Error ? e.message : …` or
   `err: redactor.redactError(err)` (the logger redacts). `error:` and `reason:` that hold a caught
   value are renamed to `err`. A `reason` that is a domain value (`reason: "budget"`) stays.
2. **Messages are static.** No template literal with `${}` and no string `+` in the message argument.
   Values go in fields: `log.info({ database: describeDb(cfg) }, "database opened")`.
3. **Ids use the existing names**: `spaceId`, `runId`, `sessionId`, `threadId`, `agentId`,
   `pluginId`, `automationId`, `repo` (`owner/name`), `pr` (number), `sha`, `path`. `space` holds a
   slug only, as `compose` already uses it.
4. **Area loggers** come from `log.child({ area })` at construction, as `compose` does now. Split
   modules take `c.log` from their context. They do not make a new child per call.
5. **No `logErr` helper.** With 3.1 in place, `{ err }` is the whole idiom, and a helper would be a
   second way to do it. **Decision:** none.

### 3.3 Level of a swallowed failure

| Level | When | Example |
| --- | --- | --- |
| `error` | Work or data is lost, or a component is down until someone acts | a space failed to open, a report could not be stored, the ops socket did not open |
| `warn` | Degraded but handled: a fallback was used, a retry is scheduled, or a best-effort step left something behind | CI unreadable so the PR shows "unknown", a cleanup left a folder, a background install did not begin |
| `debug` | Expected now and then, and only useful while debugging | a probe that may fail, an optional file unreadable for a reason other than absence |
| (none) | Truly expected outcomes, with `// ignore: <why>` (section 4) | `ENOENT` on a "does it exist" probe, `new URL()` on user text |

Never use `info` for a failure.

### 3.4 GitHub plugin: unreadable reads

Every read the plugin degrades (CI, comments, review threads, job logs) logs one `warn`. It uses the
same message per kind, so a log search finds all of them:

```ts
log.warn({ err, repo, pr, sha, source: "check runs" }, "github read failed: treated as unreadable");
```

`source` is one of `workflow runs`, `failed jobs`, `check runs`, `statuses`, `job log`, `comments`,
`review threads`, `reviews`. Folding the two CI readers into one (`ci.ts`) is the `github` step's
job. It logs inside the one `orNull` helper, so no call site can forget to.

---

## 4. Catch policy

### 4.1 The three allowed shapes

```ts
// 1. log and continue (value fallback allowed)
} catch (err) {
  log.warn({ err, runId }, "run directory cleanup failed: left for the sweep");
  return null;
}

// 2. rethrow typed, with cause
} catch (err) {
  throw new WorkspaceError("io", "The checkout could not be read.", { cause: err });
}

// 3. justified ignore: the failure is an expected outcome
} catch {
  // ignore: not a URL, so there is no host to allow
  return null;
}
await rm(tmp, { recursive: true, force: true }).catch(() => undefined); // ignore: temp dir, swept at boot
```

Narrow by code before you ignore. When only one failure is expected, check for it and log the rest,
so you do not start throwing what used to be swallowed:

```ts
} catch (err) {
  if (!isErrno(err, "ENOENT", "ENOTDIR")) log.warn({ err, path }, "could not read the run's report");
  return null;
}
```

A value result (`return { ok: false, error: errorMessage(err) }`) is shape 1 without the log: it
hands the failure to a caller that shows or records it. That is allowed, because the error is used.

When converting a site, keep its fallback value and its control flow. Only the log, the type or the
reason is new.

### 4.2 What "ignore" may be used for

Use it only where the failure is an expected outcome and nothing is lost: absence probes, parsing
untrusted text, best-effort cleanup of something swept elsewhere, closing something already closed,
and `undoOpen`-style rollbacks after the real error was already reported. Anything else is logged.

### 4.3 Enforcement: a local ESLint plugin

`eslint-rules/index.js` (new, ESM) exports `{ rules: { "catch-policy", "log-shape",
"no-helper-copies", "no-process-env" } }`. `eslint.config.js` registers it as plugin `polvo`. It
applies to `apps/api/src/**/*.ts` and `packages/**/src/**/*.ts`, and ignores `packages/ui/**` and
`**/src/testing/**`. `apps/web` and `apps/www` are out of scope for this pass. Tests live in
`scripts/eslint-rules.test.mjs` (ESLint `RuleTester` under `node --test`, so `pnpm test:scripts`
runs them).

- **`polvo/catch-policy`.** It checks every `CatchClause`, and every function literal passed as the
  argument of `.catch(fn)` or as the second argument of `.then(a, fn)`. The handler passes when any
  of these holds:
  1. its body (not counting nested functions) contains a `ThrowStatement`;
  2. its error parameter is referenced in the body;
  3. a comment matching `/^\s*ignore:\s*\S/` lies inside the handler's range, on the handler's first
     line, or on the line directly above the statement that contains it.

  Otherwise it reports "Swallowed error: log it as { err }, rethrow it typed with { cause }, or say
  why with `// ignore: <why>`." A non-literal handler (`.catch(onError)`) is not checked.
  `no-empty` with `allowEmptyCatch: false` stays.
- **`polvo/log-shape`.** It looks at calls `X.{trace,debug,info,warn,error,fatal}(…)` where `X` is an
  identifier `log` or `logger`, or ends in `.log` or `.logger`. It reports:
  - a message argument that is a `TemplateLiteral` with expressions, or a `+` with a string;
  - in the first object argument, a property `err`, `error` or `reason` whose value is a call to
    `errorMessage`, `errorText`, `errText`, `String` or `*.redactError`, or a `.message` member, or
    an `instanceof Error` conditional;
  - a property `error` or `reason` whose value is an identifier named `err`, `e`, `error` or `cause`
    ("use `err`").
- **`polvo/no-helper-copies`.** Outside `packages/base` it reports:
  - a function or `const` named `errorMessage`, `errorText`, `errText`, `sleep`, `isRecord`,
    `isObject` or `sha256Hex`;
  - the expression `x instanceof Error ? x.message : …`;
  - `new Promise((r) => setTimeout(r, …))`;
  - `createHash("sha256")…digest("hex")` as one chain.

  The message names the `@polvo/base` (or `@polvo/base/node`) import to use instead.
- **`polvo/no-process-env`**: section 1.7.

Ratchet: `foundation` lands all four rules at `"warn"`. Each implement step leaves **zero** `polvo/*`
warnings in the paths it owns; this is checked in review. The `gate` step switches them to `"error"`
and fixes anything that is left. That keeps lint green on every commit, and no step edits
`eslint.config.js` except `foundation` and `gate`.

---

## 5. Helper home

`@polvo/base` (`.`, isomorphic), each with a unit test in `packages/base/test/`:

| Export | Signature | Replaces |
| --- | --- | --- |
| `CodedError`, `isCodedError` | section 2 | |
| `errorMessage` | `(err: unknown) => string`: Error gives its message, a string gives itself, anything else gives JSON (falling back to `String(v)`) | kernel `errorMessage`, automations/research/github `errorText`, sandbox `errText`, about 56 inline `instanceof Error ? … : String(…)` |
| `sleep` | `(ms: number, signal?: AbortSignal) => Promise<void>`; resolves early on abort | engine `core/util.ts`, kernel `fake-harness`, slack `defaultSleep`, others |
| `clip` | `(text: string, max: number) => string`; one `…`, total length ≤ max (engine's semantics) | engine, web-tools, router, research, api `push/notices`. Adopt only where the output is identical; a variant with other semantics keeps a distinct name |
| `isRecord` | `(v: unknown) => v is Record<string, unknown>`; non-null object and **not an array** | db `usecases/settings`, automations `graph/validate`, shared `automation-graph/rules`. Kernel's `isObject` lets arrays through: check its call site before swapping |
| `slugify` | `(text: string, max = 40, fallback = "task") => string`; `packages/workspaces/src/paths.ts`'s exact algorithm | workspaces only (it re-exports). **Decision:** the other slug functions (`routes/instance.ts`, `market/service.ts`, both plugins' `skillDirName`) produce persisted names (space slugs, agent slugs, skill folders) with different edge cases. They stay as they are and are not in the lint guard |

`@polvo/base/node`:

| Export | Signature | Replaces |
| --- | --- | --- |
| `exists` | `(p: string, o?: { follow?: boolean }) => Promise<boolean>`; `lstat` (`stat` with `follow`), any error gives false | workspaces, engine `sessions/workdir` (`follow: true`), `harness-install/installer`, `harness-login/session`. Not ops CLI's `present`, which counts `EACCES` as present on purpose: it stays |
| `isErrno` | `(err: unknown, ...codes: string[]) => err is NodeJS.ErrnoException` | inline `(err as NodeJS.ErrnoException).code === …` |
| `sha256Hex` | `(data: string \| Uint8Array) => string` | research `text/urls`, and about 20 inline one-shot `createHash("sha256").update(x).digest("hex")`. Streaming or multi-update hashes stay as they are |

Old exports that other packages import keep working as re-exports. Kernel's `errorMessage`,
automations' `errorText` and workspaces' `slugify` are public: keep them as re-exports.

Engine's `core/util.ts`: `engine-runs` turns `sleep` and `clip` into `export { sleep, clip } from
"@polvo/base"`, so `engine-chat` files that import them from `../core/util.js` keep compiling during
the parallel wave. Each step moves its own imports to `@polvo/base`. `gate` deletes the re-exports
once nothing uses them.

---

## 6. Split plans

### 6.1 The pattern (decision: a context object, not classes)

Follow the two precedents already in the code:

- `packages/engine/src/orchestration/service.ts`: an `interface Ctx` of dependencies, locks, shared
  state and late-bound operations. Modules export `fn(ctx, …)`.
- `packages/workspaces/src/merge.ts`: `createMergeOps(d: MergeDeps)` returns an object the factory
  spreads into its result.

How to apply them:

1. The old file keeps the factory (`createRunner`, `createProposals`, …). It builds the context, wires
   the late-bound ops, and returns the same public object as before. The type
   `X = ReturnType<typeof createX>` keeps working.
2. `ctx.ts` declares `interface <Area>Ctx`:
   - `deps` and `config`, with `log` (one child), `now`;
   - **mutable state as properties of one object** (`c.state.shuttingDown = true`). Never put a
     `let` that a module captures in the context;
   - `ops`: the cross-module entry points, filled in by the factory after construction. A module calls
     another module only through `c.ops.*`. Modules never import each other, except `types.ts`,
     `ctx.ts` and pure helpers.

   This is what keeps the area free of import cycles.
3. Public types and constants move to `types.ts`. The old file re-exports them
   (`export type { … } from "./types.js"`) and the area's `index.ts` stays the same.
4. Each module is ≲500 lines. A function over 150 lines (lint Tier A) may stay in this pass; do not
   split one just to meet that.
5. Move code verbatim first, then change it. One commit for the move (it must pass tests on its own),
   then separate commits for catches, logs and helpers. That keeps `git log -M` and review readable.

### 6.2 `packages/engine/src/runs/runner.ts` (3062) — `engine-runs`

| Module | Holds | ≈ lines |
| --- | --- | --- |
| `runner.ts` | `createRunner`: builds `RunCtx` (state, `disk`, `envGuard`, `computerRuns`, `egressLog`, `dropRunUserHold`), wires `c.ops`; `outcome`, `cancel`; the public object (`wait`, `stop`, `runNetwork`, `isActive`, `shutdown`, `idle`, `addEnvProvider`, …); re-exports | 400 |
| `types.ts` | `RunEnd`, `InternalStart`, `FinishedRun`, `RunHooks`, `EngineRuns`, `EnvProviderContext`, `EnvProvider`, `SlotInfo`, `RunnerDeps`, `Runner`; `COMPUTER_NOTICE`, `CHAT_RUNS_BOUND` | 300 |
| `ctx.ts` | `RunCtx`, `Active`, `RunState` (`active`, `bySession`, `queues`, `slots`, `envProviders`, `slotListeners`, `finished`, `hooks`, `threadStarter`, `shuttingDown`, `warnedDevUntrusted`), `RunOps` (`end`, `pump`, `launch`, `execute`, `finalize`, `buildRequest`, `summarize`); `STATE_OF_REASON`, `priorCostOf`, `estimatorOf`, `afterAttempt`, `outcomeOf`, `authorOf`, `callerAgentIdsOf` | 250 |
| `start.ts` | `computerOriginOf`, `started`, `start`, `startUntrusted`, `planOf` | 330 |
| `start-session.ts` | `startInSession` | 320 |
| `scheduling.ts` | `pump`, `launch`, `end`, slot listeners | 150 |
| `request.ts` | `buildRequest`, `extraEnvOf`, `guidesOf`, `untrustedHome`, `removeUntrustedHome`, `freshHome`, `runDirOps` | 450 |
| `remote-setup.ts` | `brokerUrl`, `issueBrokerToken`, `gitUserOf`, `configureRemotes`, `noteComputer` | 120 |
| `execute.ts` | `execute`, `play`, `freshRetryAllowed`, `forgetConversation`, `storeConversation`, `chatBoundReached`, `autonomyNotice`, `alsoIn` | 450 |
| `stream.ts` | `onEvent`, `closeMessage`, `emitUsage`, `checkpoint` | 200 |
| `finalize.ts` | `finalize`, `adoptAtEnd`, `finalizeRun` | 330 |
| `summaries.ts` | `transcriptSummary`, `conversationRecord`, `summarize`, `handOver`, `askSession` | 260 |

`runs/index.ts` already re-exports from `runner.ts`. It stays unchanged, because `runner.ts`
re-exports the types.

### 6.3 `packages/engine/src/proposals/service.ts` (2140) and the cycle — `engine-chat`

**The cycle:** `proposals/service.ts` imports `asEngineError`, `shortReason` and `PublishedInfo` from
`sessions/actions.ts`, and `sessions/actions.ts` imports `createProposals`. **Fix:** new
`packages/engine/src/sessions/errors.ts` holding `asEngineError` (now passing `{ cause: err }`),
`shortReason` and `type PublishedInfo`. `sessions/actions.ts` imports them and re-exports them for its
existing importers. `proposals/*` imports from `../sessions/errors.js`. The proposals area never
imports `sessions/actions.ts`.

| Module | Holds | ≈ lines |
| --- | --- | --- |
| `service.ts` | `createProposals`: builds `ProposalCtx`, wires `ops`, returns the public object; re-exports `types.ts` and `text.ts` | 200 |
| `types.ts` | constants (`PROPOSAL_*`, `LIVE`, `ALL`, `REJECTABLE`, …), `PROPOSAL_REFUSALS`, notes (`STALE_NOTE`, …), every exported interface and type, `Proposals` | 300 |
| `text.ts` | `capped`, `cleanTitle`, `cleanBody`, `proposalTextVersion`, `sameAsSeen`, `retargetSentence` | 120 |
| `ctx.ts` | `ProposalCtx` (deps, `locks`, `tasks`, `log`, `redactErr`, `actorOf`, listeners), `refused`; shared reads `onChanged`, `changed`, `record`, `move`, `leadOfThread`, `mayAct`, `need`, `statusOf`, `measure`, `mustRow`, `mayTouch` | 300 |
| `views.ts` | `viewsOf`, `viewOf`, `viewOfRow`, `isWaiting`, `list`, `forThread`, `waiting`, `diff`, `get`, `liveOf` | 230 |
| `propose.ts` | `lowerFor`, `unmakeLower`, `proposeLocked`, `propose`, `update`, `withdraw` | 480 |
| `decide.ts` | `pinOf`, `pinState`, `goStale`, `approveLocked`, `decide`, `decideLocked`, `approveStack`, `approveFromCard` | 290 |
| `publishing.ts` | `toPublishing`, `startPublish`, `say`, `sendText`, `publish`, `publishAbove`, `blockAbove`, `settle`, `parentOpened` | 330 |
| `remote.ts` | `retarget`, `retargetLocked`, `unstrand`, `tellLead`, `prBaseMoved`, `remoteHeadOf`, `remoteMovedOn`, `remoteMoved`, `syncRemote`, `checked` | 330 |
| `recovery.ts` | `recover`, `ready` | 80 |

The rate-limit watcher is duplicated in `proposals/watch.ts` and `work/watcher.ts` (`engine-chat`).
Move it into `packages/engine/src/work/rate-limit.ts`: `rateLimitedUntil(err)`, the `RateLimited`
stop error, and `createBackoff({ now })` (per space: `until`, `blocked(spaceId)`,
`hold(spaceId, until)`). Both watchers use it.

### 6.4 `packages/engine/src/threads/service.ts` (1178) — `engine-chat`

| Module | Holds |
| --- | --- |
| `service.ts` | `createThreads`, `ThreadsCtx` wiring, `threadOf`, `currentRef`, `refOf`, `key`; the public object (≈250) |
| `types.ts` | `SendResult`, `WorkDecision`, `CommandResult`, `ThreadCommand`, `ChatCreate`, `EngineThreads`, `ThreadsDeps`, `HANDOVER_ASK_TIMEOUT_MS`, `DB_REASON`, `authorOf` (≈200) |
| `messages.ts` | `alreadySent`, `enqueue`, `agentThread`, `send`, `queuedIn`, `startNext`, `drain` (≈200) |
| `segments.ts` | `nextSegment`, `compactNow`, `freshFolder`, `command` (≈230) |
| `compaction.ts` | `beforeRunEnds`, `compactSegment`, `compact`, `afterRun` (≈110) |
| `handover.ts` | `handOverNote`, `switchNote`, `startRun` (≈110) |
| `chats.ts` | `create`, `rename`, `archive`, `unarchive` (≈110) |

### 6.5 `packages/engine/src/sandbox/slot.ts` (889) — `engine-runs`

It is already free functions over `SlotOps`, so this split only moves code. `slot.ts` keeps paths,
env, `SlotOps`, `defaultSlotOps`, `SlotError`, the folder functions (`prepareSlot`, `cleanSlot`,
`ensureShim`, …) and re-exports the rest (≈400). New files:

- `slot-scripts.ts`: the shell-script constants (`STEP_SCRIPT` … `SHIM`).
- `slot-procs.ts`: `refuseOwnUid`, `killUidProcesses`, `stopUidProcesses`, `uidHasProcesses`, `tail`,
  `run`.
- `slot-cache.ts`: the PR cache section.
- `slot-copy.ts`: `pipeline`, `copyCommitted`, `resolveHead`, `historyPlan`, `copyHistory`, `runStep`.

### 6.6 `packages/engine/src/isolation/self-test.ts` (1174) — `engine-runs`

- `self-test.ts`: ids, types, `createIsolationSelfTest`, `isolationProven`,
  `computerSelfTestPassed`, `notApplicable` (≈380).
- `ports.ts`: `API_PORTS`, `DATA_DIR_NAMES`, `publicReadable`, `REFUSED_PORT_CANDIDATES`,
  `allowedPorts`, `allowedBy`, the line constructors, `describe`, `isFirewallRefusal`, `bounded`
  (≈200).
- `lines-walls.ts`: `capsLine`, `refusedLine`, `othersLine`, `dnsLine`, `gatewayLine`, `usernsLine`,
  `apiCapsLine` (≈370).
- `lines-sandbox.ts`: `sandboxLine`, `sandboxNetwork`, `loginLine`, `egressLine` (≈150).
- `lines-computer.ts`: `environLine`, `sqliteDbLine`, `dbLine`, `apiPortLine`, `dataLine` (≈220).

`LineContext` lives in `ports.ts`. `isolation/index.ts` stays unchanged.

### 6.7 `packages/workspaces/src/workspaces.ts` (2964) — `workspaces`

Keep `createMergeOps` as the template. New `core.ts` exports `createCore(opts)` returning `WsCore`:

- resolved limits, `dataDir()`, `checkoutLocks`, `mirrorLocks`, `lockKey`, `hostGit`, `mirrorOf`,
  `checkRef`;
- the path helpers `indexFile`, `strippedFile`, `remoteNameFile`, `strippedList`, `slugOf`;
- `shareReadOnly`, `ensureParent`, `removeTree`, `mkdirsAs`, `linkMemoryAs`, `remoteOpts`,
  `allowHttp`, `isHidden`, `apiBase`, `fetch`.

| Module | Factory | Holds | ≈ lines |
| --- | --- | --- | --- |
| `types.ts` | | `CheckoutRef`, `AdoptResult`, `FileStat`, `DiffStat`, `SkippedFile`, `CheckoutStatus`, `FilePatch`, `CommitInput`, `CommitResult`, `WorkspacesOptions` | 120 |
| `core.ts` | `createCore(opts)` | above, plus `checkPinnedInput`, `checkPinnedMerge`, `cleanIdent`, `parseStat`, `statOf`, `chunks`, `localSourceDirs` | 350 |
| `snapshot.ts` | `createSnapshotOps(c)` | `tipOf` … `statusOf` (lines 469–824) | 360 |
| `agent-git.ts` | `createAgentGitOps(c, snap)` | `checkoutGitDir` … `configureRemote` (lines 824–1212) | 390 |
| `merge.ts` | `createMergeOps` (exists) | unchanged | |
| `mirrors.ts` | `createMirrorOps(c, snap)` | `createMirror`, `updateBase`, `behind`, `removeMirror` | 190 |
| `checkouts.ts` | `createCheckoutOps(c, snap, git)` | `createCheckout`, `createScratch`, `linkMemory`, `removeDirectory`, `listStale`, `lastActivity` | 260 |
| `pinned-checkouts.ts` | `createPinnedOps(c, snap, git)` | `createPinnedCheckout`, `removePinnedCheckout` | 280 |
| `actions.ts` | `createActionOps(c, snap, git)` | `isClean`, `hasUnsavedWork`, `diff`, `diffFile`, `commit`, `discard` | 180 |
| `sync.ts` | `createSyncOps(c, snap, git)` | `syncToBase`, `syncToRemote`, `carryCheckout` | 240 |
| `remotes.ts` | `createRemoteOps(c, snap, git)` | `push`, `remoteBranchOf`, `openPr`, `getPr`, `updatePr`, `remoteHead`, `upstreamOf`, `aheadOf`, `inHistory` | 330 |
| `ranges.ts` | `createRangeOps(c, snap)` | `branchChanges`, `mergeFacts`, `rangeStat`, `rangeDiff` | 230 |
| `memory.ts` | `createMemoryOps(c, snap)` | `ensureMemory`, `commitMemory` | 110 |
| `attachments.ts` | (exists) | adds `saveAttachment(c, o)` | |
| `workspaces.ts` | `createWorkspaces` | builds `c`, `snap`, `git`, then `return { ...mergeOps, assertGit, ...mirrorOps, ...checkoutOps, ...pinnedOps, ...actionOps, ...syncOps, ...remoteOps, ...rangeOps, acquireRun, revokeLease, isRunning, ...memoryOps, saveAttachment }`; re-exports `types.ts` | 150 |

Keep the order of keys in the returned object as it is today. `Workspaces` is a `ReturnType`, so its
shape must not change; the `typecheck` of `engine` and `apps/api` proves it.

**One git and exec wrapper:** `proc.ts`'s `git()` is the wrapper. Export `hostGit(cwd, args,
{ home, path, timeoutMs })` for host-owned folders that are not mirrors: no system or global config,
no prompt, with the same hardening as `git()`. `apps/api/src/settings/folders.ts` uses it and stops
using its own `execFile` and `process.env`.

### 6.8 `packages/automations/src/automations.ts` (1310) — `services`

New folder `packages/automations/src/service/`:

- `types.ts`: `KernelLike` through `Automations` (lines 84–331).
- `ctx.ts`: `AutomationsCtx` (deps, `kernel()`, `log`, maps); `lookup`, `fullLookup`, `rearm`,
  `emitChanged`, `later`, `viewOf`, `mustGet`.
- `save.ts`: `checkInput`, `refuseUnreadable`, `refuseIfOn`, `ensureThread`, `create`, `update`,
  `remove`.
- `runs.ts`: `runNow`, `loadRun`, `getRun`, `retryRun`.
- `installs.ts`: `pluginDisabled`, `pluginEnabled`, `bundlesOf`, `sourceOf`, `findInstalled`,
  `install`, `previewUpdate`, `updateFromSource`, `replaceWithSource`.
- `instances.ts`: G10.

`src/automations.ts` keeps `createAutomations` (`wire`, `tick`, lifecycle, the public object) and
re-exports `service/types.ts`. `src/index.ts` stays unchanged.

### 6.9 `apps/api/src/market/service.ts` (962) — `api`

- `hashes.ts`: `skillNameOf`, `agentSlugOf`, `agentContentHash`, `skillContentHash`, `skillKeysOf`,
  `rehashAgent`, `rehashSkill`, `liveEdges`, `versionNewer`.
- `sources.ts`: `Source`, `coreSource`, `pluginListings`, `pluginSource`.
- `entries.ts`: `MarketCtx` plus `recordOf`, `pluginFacts`, `triggerOf`, `entryDto`, `entryNow`,
  `kindOf`, `catalogContent`, `yoursOf`, `removalOf`, `installSetIds`.
- `install.ts`: `installSkill`, `installAgent`, `removeRecord`.
- `plugin-deps.ts`: `pluginAgentSlug`, `installPluginBundleDeps`, `createBundledAgents`.
- `service.ts`: `Market`, `MARKET_PLUGIN`, `createMarket` (builds `MarketCtx = { deps, sourcesOf,
  find }`) and the public object; re-exports everything other files import from it today
  (`git grep "market/service"`).

### 6.10 `apps/api/src/compose.ts` (843) — `api`

`compose.ts` stays the entry (tests import it). New `apps/api/src/compose/`:

- `build-path.ts`: `which`, `realDir`, `harnessBuildPath`, `siteKitWrapper`, `siteKitPaths`.
- `router-hook.ts`: `routerHook`.
- `harness.ts`: `createHarnessProbe`, `autoInstallHarnesses`, the harness-login `unavailable` text.
- `spaces.ts`: `createSpaceOpener({ config, kernel, engine, automations, log })` returning `{ open,
  close, degraded, openAll(active), retryHook }`. That is today's `opened`, `opening`, `degraded`,
  `undoOpen`, the boot loop and the `preHandler`.
- `plugin-store.ts`: `dbPluginStore`.
- `compose.ts`: `ComposeOptions`, `Composed`, `sidePorts` (now a re-export of config's for its
  importers, if any), `compose()` (≈400), and re-exports of what tests import from it today
  (`harnessBuildPath`, `siteKitWrapper`, `routerHook`, `sidePorts`).

### 6.11 `packages/shared/src/github.ts` (1233) — `github`

Split by its existing section comments into `packages/shared/src/github/`: `names.ts`,
`connection.ts`, `params.ts`, `nodes.ts`, `answerers.ts`, `bundled.ts`, `repos.ts`, `findings.ts`,
`runs.ts`, `limits.ts`. `packages/shared/src/github.ts` becomes the barrel (`export * from
"./github/<x>.js"` for each), so `shared/src/index.ts` and every importer stay as they are. If
`answerers.ts` goes over 500 lines, split it in two by answerer kind. A schema that references
another imports it from its sibling file, never through the barrel.

---

## 7. Steps, ownership and order

### 7.1 Flow changes (made in `health.flow.yaml`)

- **`foundation` became `foundation` plus `leaves`.** `foundation` is the shared base: `@polvo/base`,
  the error base, the redactor, lint, deps. Cleaning the leaf packages (kernel, pages, router,
  web-tools, shared, site-kit, bundles/src) is `leaves`, which runs in parallel with the wave-2 steps.
- **`engine` became `engine-runs` plus `engine-chat`.** Six thousand lines of splits fit two agents
  on disjoint folders.
- **`services` became `services` plus `api`.** `services` covers automations and the cursor, claude,
  slack and research plugins. `api` covers `apps/api/src`, which is a large area of its own.
- **`db` now depends on `foundation`.** `foundation` writes `packages/db/package.json` (the
  `@polvo/base` dependency), and `DbError` extends `CodedError`. Without the edge the two steps would
  collide.
- **New `gate` step.** It switches the `polvo/*` rules to error, deletes the transitional re-exports
  (`engine/core/util.ts`'s `sleep` and `clip`) and fixes stragglers. It depends on every
  source-owning step.
- **`flaky`** now also depends on `engine-chat` and `leaves`: it edits kernel and engine tests.
- **`review`** depends on `gate`, `flaky`, `deploy` and `roster-impl`. Every implement step reaches
  it through those.

Edges (`depends_on`):

| Step | Depends on | Why |
| --- | --- | --- |
| `foundation`, `config`, `deploy` | `design` | wave 1; disjoint files (7.2) |
| `roster-impl` | `roster` | content only |
| `db`, `leaves`, `engine-chat`, `github`, `services` | `foundation` | need `@polvo/base`; `config` touches none of their files |
| `engine-runs`, `workspaces`, `api` | `foundation`, `config` | `config` edits files they own (`engine/src/core`, `checks`, `sandbox`; `workspaces/src/remote.ts`; `apps/api/src/compose.ts`) |
| `flaky` | `engine-runs`, `engine-chat`, `services`, `leaves` | edits those packages' tests |
| `gate` | `db`, `leaves`, `engine-runs`, `engine-chat`, `workspaces`, `github`, `services`, `api` | flips lint to error over everything |
| `review` | `gate`, `flaky`, `deploy`, `roster-impl` | |

Wave 1: `foundation`, `config`, `deploy` (and `roster-impl` once `roster` is agreed). Wave 2 starts
per step as its edges allow: five steps right after `foundation`, three more after `config`. Then
`flaky` and `gate`, in parallel (tests vs. src, disjoint).

### 7.2 Who owns what

Ownership holds while the step runs. A step that is done releases its files to the steps after it.
Anything not listed belongs to nobody, and stays untouched.

| Step | Owns (edit freely) | Must not touch |
| --- | --- | --- |
| `foundation` | `packages/base/**` (new); `eslint-rules/**` (new); `scripts/eslint-rules.test.mjs` (new); `eslint.config.js`; **every** `package.json` that gains `@polvo/base`, plus `pnpm-lock.yaml`; error classes `packages/kernel/src/errors.ts`, `packages/engine/src/core/errors.ts`, `packages/workspaces/src/errors.ts`, `packages/pages/src/errors.ts`, `packages/automations/src/errors.ts`, `apps/api/src/http/errors.ts`; `packages/engine/src/redact/redactor.ts` plus `packages/engine/test/redact/**`; `packages/kernel/README.md` (import-rule line); `packages/base/README.md`; `scripts/ci-scope.mjs` and `turbo.json` only if the new package needs registering | any other source file |
| `config` | `apps/api/src/config.ts`, `apps/api/src/config/**` (new), `apps/api/src/compose.ts`, `apps/api/src/main.ts`, `apps/api/src/ops/cli.ts`, `apps/api/src/ops/env-file.ts` (new), `apps/api/bin/polvo.mjs`, `apps/api/src/plugins/registry.ts` (`harnessesForProbe` signature), `apps/api/test/config*.test.ts` and the existing tests that call `loadConfig` or `compose` only where a field changed; engine `src/core/context.ts`, `src/core/index.ts`, `src/egress/policy.ts`, `src/egress/index.ts`, `src/checks/index.ts`, `src/sandbox/index.ts`, `src/index.ts` (export list only), and the engine tests that parse env (`test/core/computer-switch`, `test/runs/limits`, `test/runs/autonomy`, `test/egress/address`, `test/checks/checks`, `test/sandbox/sandbox`, only the parser cases); workspaces `src/remote.ts`, `src/index.ts` (export list), `src/workspaces.ts` (the one `NODE_ENV` line only) | `apps/api/src/settings/folders.ts`, `apps/api/src/http/errors.ts`, any `package.json`, the plugin packages |
| `deploy` | `deploy/**`, `scripts/checks.mjs`, `scripts/checks.test.mjs`, `scripts/polvo-nft-render.test.mjs`, `scripts/dev-stack*.mjs`, `README.md`, deploy-related docs (`docs/dev.md` sections on homelab or deploy, `deploy/*/README.md`) | `scripts/ci-scope.mjs`, `scripts/test-lanes.mjs`, `scripts/eslint-rules.test.mjs` |
| `roster-impl` | `packages/bundles/content/**`, `packages/bundles/test/versions.lock.json`, `packages/ui/src/components/AgentAvatar/**`, `apps/www/src/**` (cast/market/content), `apps/www/mockups/**` | `packages/bundles/src/**` (`leaves`) |
| `db` | `packages/db/**` except `package.json` | everything else |
| `leaves` | `packages/{kernel,pages,router,web-tools,site-kit}/{src,test}/**`, `packages/bundles/src/**`, `packages/shared/src/**` except `github.ts` and `github/**` | `packages/kernel/src/errors.ts` changes beyond what is needed (foundation owned it) |
| `engine-runs` | `packages/engine/src/{core,compose,runs,sandbox,isolation,checks,recovery,egress,computer,harness-install,harness-login,secrets,redact,budget,routing,queue,intake,tools,testdb,events,extension}/**`, `packages/engine/src/index.ts`; `packages/engine/test/` for those areas plus `test/support/**` and `test/gaps/**` | `engine-chat`'s folders |
| `engine-chat` | `packages/engine/src/{proposals,threads,sessions,orchestration,delegation,approvals,work,audit}/**`, `packages/engine/src/publish.ts`, `packages/engine/src/workspaces-service.ts`; `packages/engine/test/` for those areas | `src/core/**`, `src/index.ts`, `test/support/**`. Needs from those go into the hand-off note |
| `workspaces` | `packages/workspaces/**` except `package.json`; `apps/api/src/settings/folders.ts` and its test | rest of `apps/api` |
| `github` | `packages/plugins/github/**` except `package.json`; `packages/shared/src/github.ts`, `packages/shared/src/github/**` (new) | rest of `packages/shared` |
| `services` | `packages/automations/**`, `packages/plugins/{cursor,claude,slack,research}/**`, each except `package.json` | `packages/kernel/**` |
| `api` | `apps/api/src/**` except `settings/folders.ts`; `apps/api/test/**` except folder tests | packages |
| `flaky` | test files under `packages/{kernel,engine,automations}/test/**`, `packages/plugins/{cursor,slack}/test/**`; `scripts/test-lanes.mjs` and its test; `vitest.shared.ts` if a shared fake-timer helper is needed | any `src/**` (a fix that needs a source change goes back to Nova) |
| `gate` | `eslint.config.js` (rule levels), `packages/engine/src/core/util.ts` (drop the re-exports), straggler fixes in any `src/**` | behaviour changes |

Shared files to watch:

- `packages/engine/src/core/util.ts`: owned by `engine-runs`. `engine-chat` only changes its own
  imports.
- `packages/engine/src/index.ts`: owned by `engine-runs`. `engine-chat`'s areas export through their
  own `index.ts`, which `src/index.ts` already re-exports.
- `apps/api/src/compose.ts`: `config` in wave 1, then `api`.
- `packages/workspaces/src/workspaces.ts`: one line from `config` in wave 1, then `workspaces`.
- `packages/engine/test/support/**`: `engine-runs` only. If `engine-chat` needs a helper there, it
  puts it in `test/<area>/support.ts`.
- `pnpm-lock.yaml` and `package.json` files: `foundation` only. A later step that truly needs a
  dependency stops and asks Nova.

### 7.3 What each step is checked against (review)

- `pnpm check:changed` is green on the VPS, on both backends where DB code is touched.
- Zero `polvo/*` lint warnings in the step's owned paths (`pnpm lint 2>&1 | grep polvo/`).
- Public API unchanged: `git diff origin/dev -- '**/src/index.ts'` shows only additions, except the
  removals named in this doc: the `*FromEnv` parsers, `isWorkspaceContainer` moving out of the
  engine, and `loopbackGitBaseFromEnv`.
- For a split: a move-only commit first; no module over 500 lines (`wc -l`).
- For `config`: a parity table in the hand-off note, one row per variable in section 1, with
  "before" and "after" for a valid value, an empty value and an invalid value.

---

## 8. Risks

- **Error serialization now includes stacks and causes in logs.** It goes through the redactor, but a
  cause can carry a URL with a token, for example a git remote. Test this in `foundation`: a
  credential URL in a nested `cause.message` is redacted. Because of this risk, nothing logs a raw
  `err` before `foundation` has merged.
- **`EngineError.detail` alias.** `toApiError` spreads `err.detail`. The getter must return the same
  object, and HTTP contract tests (`apps/api/test/contract/`) must not change.
- **The `Workspaces` ReturnType shape.** Spreading the ops objects must not change the key set. A
  missing key shows up as an engine typecheck error, not at runtime.
- **The order of the runner's late-bound ops.** `c.ops` is filled in before the first `start`. Make
  `createRunner` assign the ops synchronously, before it returns.
- **Config strictness.** `POLVO_GITHUB_*` as a non-URL, `POLVO_AGENT_POOL=0-…`, and a bad side port,
  `POLVO_MIN_FREE_GB` or `POLVO_UNTRUSTED_POOL` now fail at config time. All except the first two
  already failed at boot, and those two only affect dev and test setups. Everything else that was
  accepted is still accepted.
- **The `bin/polvo.mjs` merge.** It now reads `.env` when the shell set the DB. It must not overwrite
  any variable the shell set; the test covers that.
