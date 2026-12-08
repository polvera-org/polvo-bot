# Coding standards

These are the rules the code already follows. They were written down from the code, the lint
config and the package READMEs, not invented for this page. Where a rule is checked by a tool or a
test, the page says which one.

For the map of the code, read [architecture.md](architecture.md) first. For step-by-step recipes,
see [patterns.md](patterns.md).

## Tools

| Tool | Config | Run it |
| --- | --- | --- |
| TypeScript 5, strict | `tsconfig.base.json` | `pnpm typecheck` |
| ESLint 9, type-aware | `eslint.config.js` | `pnpm lint` |
| Prettier | `.prettierrc` (double quotes, semicolons, trailing commas, 100 columns) | `pnpm format:check` |
| Vitest | each package's `vitest.config.ts` | `pnpm test` |
| Turborepo | `turbo.json` (`build`, `typecheck` and `test` build their dependencies first) | `pnpm build` |

`pnpm check` runs build, lint, typecheck and test in that order. `pnpm checks`
(`scripts/checks.mjs`) is the whole check as CI scopes it, on Linux with Docker, with a `step`
scope for the one check at the end of an implementation and `full` for a merged branch;
`node scripts/checks-remote.mjs` runs it on a check host ([dev.md](dev.md#checks-on-a-check-host),
[CONTRIBUTING.md](../CONTRIBUTING.md#the-whole-check-on-one-machine-pnpm-checks)). Prettier is not part of it, and
some server files have lines longer than 100 columns. Format the lines you touch; do not reformat
a whole file in a change that is about something else.

## TypeScript

Everything extends `tsconfig.base.json`:

- `strict`, plus `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters` and
  `noFallthroughCasesInSwitch`.
- `verbatimModuleSyntax` and `isolatedModules`: import types with `import type`.
- ES modules everywhere (`"type": "module"`). Server packages use `NodeNext`, so a relative import
  ends in `.js` (`import { x } from "./x.js"`). The browser apps and the kit use `Bundler`
  resolution and leave the extension off.

ESLint adds (as errors):

- no `any` (`no-explicit-any`);
- no promise left unhandled (`no-floating-promises`, `no-misused-promises`, `await-thenable`,
  `require-await`). Use `void` for a promise you mean to drop;
- across packages, import the public entry only: `@polvo/<pkg>`, never `@polvo/<pkg>/src/...` or
  `/dist/...`;
- in `apps/web`, a view (`src/routes`, `src/components`, `src/layout`) never imports `src/mock`.

Unused names are a warning unless they start with `_`. The non-null `!` is allowed; it is common
after an index access that `noUncheckedIndexedAccess` cannot see through.

When a lint rule has to be switched off for one line, say why, on that line or the one above
(`// eslint-disable-next-line <rule> -- <reason>`). Not every existing disable does yet; new ones
should.

## Module layout

- A package is `src/`, `test/` and a `README.md`. `src/index.ts` is the public entry and the only
  thing other packages import. A few packages have secondary entries declared in `exports`:
  `@polvo/base/node`, `@polvo/kernel/harness`, `@polvo/kernel/testing`, `@polvo/db/research`,
  `@polvo/db/github`, `@polvo/db/testing`, `@polvo/shared/automation-graph`, `@polvo/ui/styles.css`,
  `@polvo/pages/testing`, `@polvo/acp/testing`, `@polvo/character/testing`,
  `@polvo/plugin-elevenlabs/testing`,
  `@polvo/plugin-github/testing`, `@polvo/plugin-research/testing` and
  `@polvo/plugin-slack/testing`. A `/testing` entry is for tests: ESLint refuses every one in
  production sources, except in another package's own testing entry.
- Larger packages are split by area: a folder with its own `index.ts`, re-exported from
  `src/index.ts` with one line (`packages/engine/src/`). An area never exports from inside another
  area's folder.
- The engine's areas are in five groups that import one way: safety imports no area; the run
  environment and harness operations import safety; the core imports safety and the run
  environment, never product. Product imports all but harness operations; `src/index.ts` re-exports them all. `ENGINE_AREAS` in
  `eslint.config.js` lists them, with each accepted exception (`except`) and its reason. No
  exception starts in the core or in safety: when the core needs product code at run time, the
  product side registers it through the extension point (`EngineExtension`, such as
  `pullRequests`), and the core works without it.
- A new package needs a second consumer, or a dependency rule that a folder cannot enforce. A
  folder with a check comes first.
- When a file moves, the scripts and lint blocks that name its path change in the same commit.
  `scripts/path-keys.mjs` fails on a path that matches no file.
- Dependencies point one way. The kernel imports `@polvo/base` only; plugins import the kernel and
  never the engine; packages reach the engine through the kernel's service keys. The full list is
  in [architecture.md](architecture.md#who-may-import-whom).
- A factory takes its dependencies as arguments (`createEngine({...})`, `createPagesService({...})`,
  `createApp(deps)`). Nothing below the composition root reads `process.env`: configuration is
  parsed once, by `loadConfig` in `apps/api/src/config.ts` (with its slices in
  `apps/api/src/config/`), and each package gets a typed slice of it. That is what lets every
  package be tested alone. Only `apps/api/src/main.ts` and the ops CLI (`apps/api/src/ops/cli.ts`)
  read the environment; `polvo/no-process-env` reports any other read in `apps/api/src` or a
  package's `src` (test helpers under `src/testing/` aside). A new setting is read in the config
  module and documented in [apps/api/README.md](../apps/api/README.md#configuration).
- Most source files open with a short comment that says what the file is for and why it is shaped
  that way. Keep it true when you change the file.

## Naming

| Thing | Convention | Example |
| --- | --- | --- |
| Package | `@polvo/<name>`; plugins `@polvo/plugin-<name>` in `packages/plugins/<name>` | `@polvo/plugin-slack` |
| Factory | `create<Thing>` | `createKernel`, `createPagesService` |
| Definition helper | `define<Thing>` | `definePlugin`, `defineTool`, `defineNode` |
| Route module | `<name>Routes(app, ctx)` in `apps/api/src/modules/<domain>/<domain>.routes.ts` | `skillRoutes` in `modules/skills/skills.routes.ts` |
| DTO mapper | `<thing>Dto(row)` in `apps/api/src/dto/` (`map.ts`, or `<domain>.ts` beside it) | `skillDto` |
| Shared schema | `<thing>Schema` (output), `<thing>InputSchema`, `<thing>PatchSchema`; types `<Thing>Dto`, `<Thing>Input`, `<Thing>Patch` | `skillSchema`, `SkillPatch` |
| React component | `PascalCase.tsx` | `SkillRow.tsx` |
| Hook | `use<Thing>` | `useSkills`, `useSpaceQuery` |
| Test | `<subject>.test.ts(x)` under `test/` | `test/stream.test.ts` |
| Tool name | `<plugin id>_<verb>`, lower snake case | `slack_post`, `page_publish` |
| Automation step type | `<plugin id>.<name>` | `core.schedule`, `slack.message` |
| Bundle key | `<plugin>/<slug>`, never changed once published | `core/pixel` |
| Environment variable | `POLVO_<NAME>` (three of the API's own have no prefix: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `CREDENTIALS_MASTER_KEY`) | `POLVO_DATA_DIR` |
| CSS class in the kit | `polvo-<component>`, `polvo-<component>--<variant>` | `polvo-button--sky` |
| Design token | `--polvo-<name>` | `--polvo-text-muted` |

Server files are kebab-case; `apps/api/test/module-layout.test.ts` checks `apps/api/src`.
`packages/shared` keeps two older names (`agentProfile.ts`, `agentStyle.ts`). In the web app and
the kit a component is `PascalCase.tsx` and other files match the folder they are in.

Units go in the name: money is an integer number of micro-dollars (`costMicrousd`), and durations
are milliseconds (`timeoutMs`).

## Errors

- **A package throws its own typed error with a `code`**: `KernelError`, `EngineError`,
  `WorkspaceError`, `AutomationError`, `PagesError`, `DbError`, `GithubError` and the rest. Each
  extends `CodedError` from `@polvo/base` and sets its own `name`. Callers branch on the code (or
  `isCodedError(err, code)`), never on the message.
- **A rethrown error keeps its cause.** When you catch an error and throw your own, pass the
  original: `throw new WorkspaceError("git", "The checkout could not be read.", { cause: err })`.
  The cause never reaches a response body; it reaches the logs, redacted.
- **The API maps them in one place**, `apps/api/src/http/errors.ts`. A route only throws:
  `notFound("That skill")`, `conflict("...")`, `invalid("...")` or an `ApiError`. Every error
  response is `{ error: { code, message, details? } }`, and the codes and their HTTP statuses are
  the list in `packages/shared/src/errors.ts`.
- **Expected outcomes are values, not exceptions.** A repository returns `busy` or `duplicate`
  from `createRun`, and `null` or `changed: false` from a compare-and-set that lost. A tool call
  answers `{ status: "refused", reason, message }`. The router and the writing helpers never
  throw. A harness's event stream never throws: a crash is a fatal `error` event.
- **Messages are for a person.** Say what happened and what to do next, in a sentence, without a
  code or a stack. A refusal an agent reads is written so the owner can read it too.
- **No error carries a secret.** Credential errors name the slot, never the value.
- **Fail at boot, all at once.** Configuration problems are collected and reported together
  (`ConfigError`), and the API exits with code 2.

### Catching

Every `catch` (and every function literal passed to `.catch()` or as the second argument of
`.then()`) takes one of three shapes. `polvo/catch-policy` reports anything else.

```ts
// 1. Log it and go on (a fallback value is fine).
} catch (err) {
  log.warn({ err, runId }, "run directory cleanup failed: left for the sweep");
  return null;
}

// 2. Rethrow it typed, with the cause.
} catch (err) {
  throw new WorkspaceError("git", "The checkout could not be read.", { cause: err });
}

// 3. Ignore it, and say why: the failure is an expected outcome.
} catch {
  // ignore: not a URL, so there is no host to allow
  return null;
}
await rm(tmp, { recursive: true, force: true }).catch(() => undefined); // ignore: temp dir, swept at boot
```

`// ignore: <why>` is for expected outcomes where nothing is lost: an absence probe, parsing
untrusted text, cleanup of something swept elsewhere, closing something already closed, a rollback
after the real error was reported. When only one failure is expected, narrow to it and log the
rest:

```ts
} catch (err) {
  if (!isErrno(err, "ENOENT", "ENOTDIR")) log.warn({ err, path }, "could not read the run's report");
  return null;
}
```

Returning the failure as a value (`{ ok: false, error: errorMessage(err) }`) to a caller that
shows or records it counts as handling it.

## Logging

- **Log through the logger you were handed** (`deps.log`, `ctx.log`, `req.log`, or an area's
  `log.child({ area })` made once at construction). Every line passes the redactor.
- **The message is static; values go in fields.** No template literal with `${}` and no string
  `+` in the message: `log.info({ database: describeDb(cfg) }, "database opened")`.
- **`err` is the thrown value itself**: `log.warn({ err, runId }, "…")`. Never `err.message`,
  `String(err)`, `errorMessage(err)` or a redacted copy. The redactor keeps an Error's name,
  message, code, stack, details and cause, all redacted. A field named `error` or `reason` never
  holds a caught error (a `reason` that is a domain value, like `"budget"`, is fine).
- **Ids use the usual names**: `spaceId`, `runId`, `sessionId`, `threadId`, `agentId`, `pluginId`,
  `automationId`, `repo` (`owner/name`), `pr`, `sha`, `path`. `space` holds a slug only.
### Level of a failure you handled

| Level | When |
| --- | --- |
| `error` | Work or data is lost, or a part is down until someone acts (a space did not open, a report was not stored) |
| `warn` | Degraded but handled: a fallback was used, a retry is scheduled, a best-effort step left something behind |
| `debug` | Expected now and then, useful only while debugging (a probe that may fail) |
| none | An expected outcome, with `// ignore: <why>` |

Never `info` for a failure.

## Shared helpers (`@polvo/base`)

Do not write your own copy of these; `polvo/no-helper-copies` reports one outside `packages/base`
and names the import to use.

| Import | Exports |
| --- | --- |
| `@polvo/base` (node and browser) | `CodedError`, `isCodedError`, `errorMessage`, `sleep`, `clip`, `isRecord`, `slugify` |
| `@polvo/base/node` (server only) | `exists`, `isErrno`, `sha256Hex` |

Signatures are in the [base README](../packages/base/README.md).

## The `polvo/*` lint rules

`eslint-rules/index.js` is a local ESLint plugin, registered as `polvo` in `eslint.config.js`. Its
rules are errors in `apps/api/src/**` and `packages/**/src/**` (not `packages/ui`, not
`src/testing/**`), except `polvo/engine-areas`, which covers `packages/engine/src` only:

| Rule | Reports |
| --- | --- |
| `polvo/catch-policy` | a handler that neither throws, uses the error, nor has an `// ignore: <why>` comment |
| `polvo/log-shape` | a message built with `${}` or `+`; `err`, `error` or `reason` set to `errorMessage(…)`, `String(…)`, `.message`, a redacted copy or an `instanceof Error` conditional; a caught error under `error` or `reason` instead of `err` |
| `polvo/no-helper-copies` | a local `errorMessage`, `errorText`, `errText`, `sleep`, `isRecord`, `isObject` or `sha256Hex`; `x instanceof Error ? x.message : …`; `new Promise((r) => setTimeout(r, …))`; a one-shot `createHash("sha256")…digest("hex")` |
| `polvo/no-process-env` | `process.env` outside `apps/api/src/main.ts` and `apps/api/src/ops/cli.ts` |
| `polvo/engine-areas` | an import, `export … from`, `import()` or `import("…").T` from one engine area into another that its group may not import (`ENGINE_AREAS`) and that `except` does not list; an area in no group |
| `polvo/no-spawn` | an import, `export … from`, `import()` or `require()` of `node:child_process`, `child_process`, `node:cluster` or `execa`, and `process.kill` of a process group (`-pid`), outside the local launcher (`packages/kernel/src/harness/local/`) |

Their tests are `eslint-rules/index.test.mjs`, and `eslint-rules/engine-areas.test.mjs`, which
holds `ENGINE_AREAS` to the folders on disk and its `except` list to the real imports, with no
line from the core or safety. `pnpm lint` runs them (`lint:root`).

## Tests

- Tests live in a `test/` folder beside `src/`, not next to the files they test. The engine keeps
  `test/<area>/` to mirror `src/<area>/`. The API keeps one contract test per module,
  `test/contract/<domain>.test.ts`. A test moves in the commit that moves its subject.
- Everything runs under Vitest with no browser. UI tests use jsdom and Testing Library. Do not add
  browser automation to a test suite. Visual and interactive checks happen outside the tests, in a
  real browser with `agent-browser` (`pnpm web:screenshot <route ...>` for `apps/web`; see
  `AGENTS.md`), and a person still has the final say on design.
- **Database tests run on a real database, both backends.** `POLVO_TEST_DB=sqlite` gives each
  test file a fresh SQLite directory; unset (or `pg`), they read `TEST_DATABASE_URL`, refuse a
  database named `polvo`, and skip with a message when no Postgres is reachable. They create and
  drop their own throwaway databases or spaces, and are safe to run in parallel. A suite about
  Postgres itself skips on SQLite with `describe.skipIf(pgOnly)` (`vitest.shared.ts`); anything
  else must pass on both.
- **No test calls a model.** The kernel ships a fake harness and a stand-in CLI that replays
  recorded output (`@polvo/kernel/testing`). Use them.
- **Run the conformance suite** for anything that implements a kernel contract: a plugin, a
  harness, a tool, a channel, an automation step.
- The API has contract tests (`apps/api/test/contract/`) that drive the composed server with the
  web app's own client code and parse every answer with the shared schemas. A change to a route
  or a DTO shows up there.
- The web app's mock server (`apps/web/src/mock`) answers the same paths with the same shapes.
  When a contract changes, change the mock in the same pull request.
- A bundled agent, skill or automation has a version and a content hash in
  `packages/bundles/test/versions.lock.json`. Changing content without raising the version fails
  a test.

## Routes and services (`apps/api`)

- A route module is a folder, `src/modules/<domain>/`, with `<domain>.routes.ts` and the helpers
  only its routes use. A route file exports one function `xRoutes(app, ctx)`, registered by hand
  in `src/app.ts`. `ctx` carries `deps` (`src/deps.ts`): the packages, already built. A route can
  reach a package only through what `deps` lists.
- A module never imports another module, and nothing but `src/app.ts` imports a module. Code
  that two modules share, or that boot, config or the ops CLI also needs, is host code outside
  `modules/`: `src/http/` for Fastify plumbing and errors, `src/dto/` for mappers, a named file or
  folder at `src/` for the rest (`market/`, `push/`, `spaces.ts`).
  `test/module-layout.test.ts` checks both rules; an exception is an entry in its `ALLOWED` list
  with a reason.
- Routes are thin: validate, call, map, answer. Logic lives in a package or a repository.
- A route declares zod schemas for its `params`, `querystring` and `body`, and for its `response`
  where it answers JSON of one shape. The shapes come from `@polvo/shared`. Fastify validates the
  input and serializes the answer through them (`fastify-type-provider-zod`).
- Database access goes through `@polvo/db`'s functions with the request's space,
  `spaceOf(req)` from `src/http/context.ts`. Several statements that must be one transaction are
  one usecase in `packages/db/src/usecases/api.ts`, not a loop of calls in the route.
- Rows are mapped to DTOs in `src/dto/` and nowhere else.
- The route table is pinned in `test/fixtures/route-table.txt`. A new or changed route updates it
  (`POLVO_UPDATE_ROUTE_TABLE=1` on `test/route-table.test.ts`), so the API surface shows in the
  diff.
- Authentication, the space check and the CSRF check are one global guard
  (`src/http/guard.ts`). A route does not check them again. A host-level route opts out of the
  space check with `config: { space: "none" }`.
- Anything that leaves the app or cannot be undone goes through an approval or a typed
  confirmation, checked again on the server whatever the app did.

## Repositories and migrations (`packages/db`)

- A repository is a plain function in `src/repos/` whose first argument is the `Db` port. It
  writes SQL once, with the package's `sql` tag (values are bound; `sql.id` for identifiers), and
  maps values through the codecs, so it runs on Postgres and SQLite. The caller (the index's
  `(space, …)` form, or a usecase) chooses the scope and the transaction; a repository never opens
  its own.
- Prefer one statement. State changes that can race are a compare-and-set in the `WHERE` clause.
  Conflicts that are expected use `ON CONFLICT DO NOTHING` and return a value.
- Queries on one handle run one after another, never with `Promise.all` over one client.
- Patches ignore `undefined`; pass `null` to clear a field.
- **Migrations:** hand-written SQL, one new file per change in each backend: Postgres
  `packages/db/drizzle/{tenant,landlord}/` (plus its `meta/_journal.json` entry) and SQLite
  `packages/db/migrations/sqlite/{space,landlord}/`. **Never edit a migration that has shipped.**
- **The database boundary:** no SQL, driver or handle outside `packages/db`. Other packages call
  its repositories and usecases; their tests use `@polvo/db/testing`. ESLint and
  `scripts/db-boundary.mjs` fail the build otherwise.
- Plugins do not own migrations: every table is in the tenant schema folder.
- **The process boundary:** nothing starts a process except through the
  `Launcher` (`@polvo/kernel/harness`): `execCapture`, `launcher.exec`, `launcher.spawn`. Only
  the local launcher (`packages/kernel/src/harness/local/`) imports `node:child_process`; the
  local rule `polvo/no-spawn` fails the build anywhere else. Tests and scripts are exempt.
  The Sandcrab launcher (`@polvo/launcher-sandcrab`) is the other way in: it starts harness runs
  in sandboxes through the Sandcrab SDK, and it is the only package that may import it.
  `@typescript-eslint/no-restricted-imports` refuses `@sandcrab/*` everywhere else
  (`sandcrabBoundary` in `eslint.config.js`, tested in `eslint-rules/index.test.mjs`). A later
  config block that sets that rule replaces its patterns, so such a block restates them, as the
  web views' block does.
  The privilege drop and the spawn that `@polvo/kernel/testing` exports are for tests: ESLint
  refuses that entry in production sources. [patterns.md](patterns.md#run-a-command) has the
  recipe.

The full conventions are in the [db README](../packages/db/README.md).

## The DTO contract between the API and the web app

`packages/shared` is the contract. One zod schema is the source for the API's validation and for
the web app's types.

- A shape that crosses the wire is defined in `packages/shared/src/<domain>.ts` and exported from
  its `index.ts`. The API validates with the schema; the web app imports the inferred type.
- Shapes the API needs that `shared` does not have yet are kept in `apps/api/src/dto/pending.ts`,
  each with a one-line note, until they move.
- Run events are defined in the kernel, and `shared` mirrors them for the browser.
- Dates are ISO strings. Money is integer micro-USD. Row ids are UUIDs; Market entries are
  addressed by their bundle key.
- Secrets are write-only: a credential's value goes in and never comes back out.
- When a shape changes, change four things together: the shared schema, the route and its mapper,
  the web mock, and the tests.

## Frontend rules

These apply to `apps/web`, `apps/www` and `packages/ui`. The authority is
[packages/ui/DESIGN-A.md](../packages/ui/DESIGN-A.md); [design-system.md](design-system.md) is the
short version.

1. **Kit components only.** Never use a bare `<select>`, an unstyled `<input>`, `<textarea>`,
   `<button>` or dialog, or a default scrollbar where `@polvo/ui` has a component (`Select`,
   `Input`, `Textarea`, `Button`, `Dialog`, `ScrollArea` and the rest). A native control is drawn
   by the browser and ignores the theme. If the component you need does not exist, add it to
   `@polvo/ui` and use it everywhere; do not add one more native control.
2. **Raw colours only in the token file.** `packages/ui/src/theme/tokens.css` is the only file
   with raw colour values. Everything else reads `var(--polvo-*)`. The same goes for radius,
   spacing, durations and elevation.
3. **Light and dark, both checked.** Every new screen and component must be correct in both
   themes before it is done.
4. **Hover against active.** Check each `:hover` against its selected or active state for
   contrast, in both themes. A more specific `:hover` rule quietly beating a selected rule is a
   bug we have had more than once. Hover and pressed are overlays painted as `background-image`;
   selection is a `background-color`. Keep them on separate channels. Text contrast is asserted in
   `packages/ui/test/contrast.test.ts`.
5. **No nested cards.** If something can be printed on the page without a border or a card, it
   is. Lists are rows ruled by hairlines. A card is an object you can pick up, something floating
   (menu, dialog, sheet, toast), or the one thing waiting on a yes or a no. Never a card inside a
   card.
6. **No mascot on consent surfaces.** Approval cards, delete dialogs, the Market's update sheet
   and any screen that asks for access are plain: no character, no expressions. A plugin has no
   face either.
7. **Phosphor icons only.** One icon set, `@phosphor-icons/react`, drawn through the kit's
   `Icon`. Import each glyph from its own file
   (`@phosphor-icons/react/dist/csr/<Name>`), never from the package root.
8. **Four colours, one job each.** Ink is words and consent. Sky is Polvo and work in motion.
   Lime means something waits on the owner. Flame means it failed or cannot be undone. Do not use
   one for another's job, or for decoration.
9. **State is never colour alone.** An agent's state is a face, a pose and a glyph, and it is also
   said in words next to it (`StatusPill`).
10. **Motion means something is happening.** Durations come from the tokens, which are zero under
    "reduce motion".
11. **Phone width.** 360 px with no horizontal scroll. Targets are at least 44 by 44 px.
    Everything works with a keyboard, and focus is always visible.

In `apps/web`:

- A screen reaches the network only through `src/api`. Server state lives in TanStack Query;
  space-scoped queries use `useSpaceQuery`, so nothing is requested without a space.
- Each area owns one folder under `src/routes/` and exports its routes from that folder's
  `index.tsx`.
- Loading, error and empty are drawn the same way everywhere: use `QueryView`.

A kit component is a folder under `packages/ui/src/components/<Name>/` with the component, its
CSS, an `index.ts` and a `USAGE.md`, plus a test in `packages/ui/test/`.

## Writing for the interface

- Short, plain, friendly. Write to one person.
- A button is a verb and a noun: "Add a key".
- No jargon. Words of ours get a plain gloss: say "needs your OK", not "approval"; "keys &
  logins", not "credentials"; "hand work to", not "delegate"; "folder", not "workspace". Never
  show "session", "segment", "node", "edge" or "DTO".
- Errors say what happened and what to do next, without blame and without codes.
- No exclamation marks to sound friendly.
- Say only what the app does. No claims the product cannot back.
- On the landing page every word lives in `apps/www/src/content.ts`, so it can be reviewed in one
  place.

Docs follow the same voice: plain English, short sentences, active voice, and say what is
uncertain or untested.

## Secrets

- **Never log a secret.** The API's logger (`apps/api/src/logger.ts`) writes through the redactor,
  and request cookies and authorization headers never reach a log line. Log through the logger
  you were handed (`deps.log`, `ctx.log`, `req.log`), so the line passes the redactor. Do not build
  a second one.
- **Never put a secret in a transcript.** Nothing a model reads or writes may contain one: not a
  prompt, not a tool result, not a run event, not a card. Tool output is redacted, and a secret
  callback that returns its own secret is refused.
- **A secret exists only inside a callback**: `ctx.secrets.use(slot, fn)` or
  `credentials.withSecret(...)`. Do not copy it into a variable that outlives the call.
- **Never on a command line.** Tokens go to a harness through a private file or the environment,
  never `argv`.
- **Never in git, fixtures or tests.** Recorded CLI output in `test/fixtures` is scrubbed. Use
  obviously fake values in tests.
- **Do not read `.env` files** from code or from an agent. `apps/api/.env` is written once by the
  dev stack, readable only by you, and never printed.
- A link that works without signing in (a page preview) is treated as a secret: it reaches the
  owner on a card and never reaches a model.
