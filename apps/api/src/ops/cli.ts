// `polvo`: host commands for the operator (AUTH-6). Password reset happens here, on the host,
// never through the web: whoever can run this already owns the machine.
//
//   polvo migrate                          landlord + every space, to current
//   polvo reset-password --email <email>   new password from stdin; signs out every device
//   polvo vapid-keys                       a fresh Web Push key pair, as env lines
//   polvo push-test --email <email>        a test notification to every device of that user
//   polvo verify                           the running API tests its walls again, line by line
//   polvo export-settings <file>           this instance's settings to a JSON file (mode 0600)
//   polvo import-settings <file>           those settings into a new, empty instance
//   polvo db-backup <dir>                  SQLite: an online copy of every database file into a new folder
//   polvo db-restore <dir>                 SQLite: such a copy in place of the database (server stopped)
//   polvo db-user-count                    SQLite: how many accounts, read while the server runs
//
// Development: `pnpm --filter @polvo/api polvo <command>` with POLVO_DB (or DATABASE_URL) in the
// environment.
import { constants } from "node:fs";
import { access, lstat, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  DatabaseLockedError,
  SettingsTransferError,
  SqliteBackupError,
  backupSqlite,
  dbConfigFrom,
  exportSettings,
  getUserByEmail,
  importSettings,
  migrateAll,
  openDatabase,
  resetPasswordHash,
  restoreSqlite,
  sqliteUserCount,
} from "@polvo/db";
import type { DbConfig, ImportSettingsSummary, MigrateLogger, SettingsBundle } from "@polvo/db";
import type { Logger } from "@polvo/kernel";
import type { PushTestResultDto } from "@polvo/shared";
import { hashPassword } from "better-auth/crypto";

import { errorMessage } from "@polvo/base";
import { HARNESS_ROOT, MASTER_KEY_ENV, createIsolationSelfTest, masterKeyFromEnv, openSecrets } from "@polvo/engine";

import { isWorkspaceContainer, isolationOf, vapidFromEnv } from "../config.js";
import { askIsolation, opsSocketPath, reportLines, sandcrabOk } from "./isolation.js";
import { createPushNotifier } from "../push/notifier.js";
import { dbPushStore } from "../push/store.js";
import { createWebPushSender, generateVapidKeys } from "../push/webpush.js";
import type { VapidKeys } from "../push/webpush.js";

export const USAGE = `Usage: polvo <command>

Commands:
  migrate                         Apply database migrations (landlord and every space).
  reset-password --email <email>  Set a new password, read from stdin. Signs out every device.
  vapid-keys                      Print a new Web Push key pair as POLVO_VAPID_* lines.
  push-test --email <email>       Send a test notification to every device of that user.
  verify                          Ask the running API to test its walls again; print each line.
                                  Exit 0 only when every line passes.
  export-settings <file>          Write this instance's settings (users and sign-in, spaces,
                                  agents, skills, credentials, workspaces, automations, plugins,
                                  permission rules) to a new JSON file, mode 0600. No chats,
                                  runs, history or pages (pages are content: polvo backup
                                  keeps them). Stop the server first on SQLite.
  import-settings <file>          Read such a file into a new, empty instance (refused when it
                                  has users or spaces). Needs the same CREDENTIALS_MASTER_KEY as
                                  the exporting instance.
  db-backup <dir>                 SQLite only: copy every database file (polvo.db and each
                                  space's) into the new folder <dir>, with a manifest, while the
                                  server runs. Each copy is checked; folders 0700, files 0600.
                                  polvo backup runs it; Postgres is dumped with pg_dump instead.
  db-restore <dir>                SQLite only: put such a folder in place of the database. Stop
                                  the server first. The database as it was is moved aside to
                                  <database dir>.before-restore-<time>, never deleted.
  db-user-count                   SQLite only: print how many accounts the database holds (0
                                  when there is no database yet). Works while the server runs.

Environment: POLVO_DB (or DATABASE_URL, or POLVO_DATA_DIR for SQLite there); push-test also needs POLVO_VAPID_PUBLIC_KEY,
POLVO_VAPID_PRIVATE_KEY and POLVO_VAPID_SUBJECT; verify needs POLVO_DATA_DIR and runs as the
API's own user.

The settings file holds password hashes and encrypted credentials: keep it private, and delete
it once imported.`;

type Env = Record<string, string | undefined>;
type Out = { log(msg: string): void; error(msg: string): void };

const MIN_PASSWORD = 8;

async function readStdin(stdin: NodeJS.ReadableStream & { isTTY?: boolean }, out: Out): Promise<string> {
  if (stdin.isTTY) out.log("New password (it will show as you type; end with Enter):");
  let data = "";
  for await (const chunk of stdin) {
    data += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if (stdin.isTTY && data.includes("\n")) break;
  }
  return data.split(/\r?\n/)[0] ?? "";
}

/** Sets the owner's password and deletes their sessions. Returns false when there is no such user. */
export async function resetPassword(email: string, password: string): Promise<boolean> {
  if (password.length < MIN_PASSWORD) throw new Error(`The password must be at least ${MIN_PASSWORD} characters.`);
  const user = await getUserByEmail(email);
  if (!user) return false;
  const hash = await hashPassword(password);
  if (!(await resetPasswordHash(user.id, hash))) throw new Error("That user has no password sign-in.");
  return true;
}

/** The settings screen's "Send a test", from the host. Null when there is no such user. */
export async function pushTest(email: string, vapid: VapidKeys): Promise<PushTestResultDto | null> {
  const user = await getUserByEmail(email);
  if (!user) return null;
  const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
  const notifier = createPushNotifier({
    // No events here: the CLI only sends the test.
    events: { on: () => ({ dispose() {} }), emit() {} },
    sender: createWebPushSender({ vapid }),
    store: dbPushStore,
    source: { approval: () => Promise.resolve(null), run: () => Promise.resolve(null) },
    log: quiet,
  });
  try {
    return await notifier.test(user.id);
  } finally {
    notifier.dispose();
  }
}

/**
 * True unless nothing is at `p` (ENOENT, ENOTDIR). EACCES counts as there: asking then says why
 * the caller cannot open it, which is the truth.
 */
async function present(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

/**
 * The harness install root, as `polvo verify` runs (as the API's own user): the API installs the
 * harness CLIs there and builds the page toolchain there for the sandbox, in every isolation mode.
 * A folder that user cannot write passes every wall and still breaks both (rc.1 live QA, finding 1).
 */
async function harnessRootLine(root: string): Promise<{ ok: boolean; line: string }> {
  try {
    await access(root, constants.W_OK | constants.X_OK);
    return { ok: true, line: `  pass  Harness folder: ${root} is writable by this user, so harness CLIs can be installed.` };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? errorMessage(err);
    return {
      ok: false,
      line: `  FAIL  Harness folder: ${root} is not writable by this user (${code}), so harness CLIs cannot be installed and the sandbox cannot build pages. It must belong to polvo: a restart (polvo restart) gives a root-owned one to polvo.`,
    };
  }
}

/**
 * `polvo verify`. When the running API's ops socket is there it is asked, whatever this process's
 * own environment says, and the API's own answer is printed (src/ops/isolation.ts says why the
 * checks are not run here). That is how an operator runs it: `docker compose exec -u polvo
 * workspace node /opt/polvo/current/apps/api/bin/polvo.mjs verify` gets the container's
 * environment, not the API's, so POLVO_WORKSPACE (exported by the entrypoint to the API alone) is
 * missing (foundation review m2). Without a socket the local decision stands: where the self-test
 * does not apply (isolation none, or not the workspace container) it says so without asking
 * anyone, since the API opens its socket only where it applies. With POLVO_ISOLATION=sandcrab the
 * API's answer also says whether its Sandcrab server answers, its template's self-test passed,
 * and `polvo-site` ran in a sandbox at start (agents build pages with it). Last, a line of its own:
 * whether this user can write the harness install root (`harnessRoot`, default HARNESS_ROOT).
 * Exit 0: every line passed (and the Sandcrab server is fine, when there is one). 1: a line
 * failed, or not applicable. 2: no answer.
 */
export async function verify(
  env: Env,
  out: Out,
  o: { timeoutMs?: number; harnessRoot?: string } = {},
): Promise<number> {
  const dataDir = env.POLVO_DATA_DIR?.trim();
  const socket = dataDir ? opsSocketPath(dataDir) : null;
  if (!socket || !(await present(socket))) {
    const isolation = isolationOf(env.POLVO_ISOLATION);
    if (isolation === "none" || !isWorkspaceContainer(env)) {
      // Not applicable: the self-test decides that without running anything.
      const r = await createIsolationSelfTest({
        config: { isolation, workspaceContainer: isWorkspaceContainer(env), maxRuns: 1, testPgUrl: null },
        probeAs: null,
        egressPort: null,
      }).run();
      for (const l of reportLines(r)) out.log(l);
      return 1;
    }
    if (!socket) {
      out.error("POLVO_DATA_DIR is not set: it says where the running API keeps its ops socket.");
      return 2;
    }
  }
  let r;
  try {
    r = await askIsolation(socket, o);
  } catch (err) {
    out.error(errorMessage(err));
    return 2;
  }
  const harness = await harnessRootLine(o.harnessRoot ?? HARNESS_ROOT);
  const passed = r.passed && sandcrabOk(r) && harness.ok;
  for (const l of [...reportLines(r), harness.line]) {
    if (passed) out.log(l);
    else out.error(l);
  }
  return passed ? 0 : 1;
}

export const SETTINGS_FILE_WARNING =
  "The file holds password hashes and encrypted credentials: keep it private (mode 0600), and delete it once imported.";

/** `polvo export-settings <file>`: the bundle, written to a new file only its owner can read. */
export async function exportSettingsTo(file: string): Promise<SettingsBundle> {
  const bundle = await exportSettings();
  // `wx`: never overwrite; 0600 from the first byte (the umask can only take bits away).
  await writeFile(file, `${JSON.stringify(bundle, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  return bundle;
}

/**
 * `polvo import-settings <file>`. Before anything is written, one credential of the bundle is
 * opened with this instance's CREDENTIALS_MASTER_KEY: a different key would leave every secret
 * unreadable.
 */
export async function importSettingsFrom(file: string, env: Env): Promise<ImportSettingsSummary> {
  const text = await readFile(file, "utf8");
  let bundle: unknown;
  try {
    bundle = JSON.parse(text);
  } catch (err) {
    throw new SettingsTransferError("bundle_invalid", `${file} is not JSON`, { cause: err });
  }
  const key = masterKeyFromEnv(env);
  return importSettings(bundle, {
    verifyCredential: (c) => {
      if (!key) throw new Error(`${MASTER_KEY_ENV} is not set`);
      openSecrets(key, { spaceId: c.spaceId, credentialId: c.credentialId }, c);
    },
  });
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The server's notices during a migration, on stderr: this CLI has no log. */
const migrateLog = (out: Out): MigrateLogger => ({
  warn: (fields, msg) => out.error(`${msg}: ${JSON.stringify(fields)}`),
});

export async function main(
  argv: string[],
  env: Env,
  io: { stdin?: NodeJS.ReadableStream & { isTTY?: boolean }; out?: Out } = {},
): Promise<number> {
  const out: Out = io.out ?? { log: (m) => console.log(m), error: (m) => console.error(m) };
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help") {
    out.log(USAGE);
    return command ? 0 : 2;
  }
  if (command === "vapid-keys") {
    const keys = generateVapidKeys();
    out.log(`POLVO_VAPID_PUBLIC_KEY=${keys.publicKey}`);
    out.log(`POLVO_VAPID_PRIVATE_KEY=${keys.privateKey}`);
    out.log("POLVO_VAPID_SUBJECT=mailto:you@example.com");
    return 0;
  }
  if (command === "verify") return verify(env, out);
  let cfg: DbConfig;
  try {
    cfg = dbConfigFrom(env);
  } catch (err) {
    out.error(errorMessage(err));
    return 2;
  }
  try {
    if (command === "migrate") {
      if (cfg.kind === "sqlite") {
        // Opening migrates the landlord; each space file migrates when it is next opened.
        await openDatabase(cfg).close();
        out.log("Migrations applied (landlord; each space when it is next opened).");
        return 0;
      }
      const { spaces } = await migrateAll(cfg.url, { logger: migrateLog(out) });
      out.log(`Migrations applied (landlord and ${spaces} space${spaces === 1 ? "" : "s"}).`);
      return 0;
    }
    if (command === "reset-password") {
      const { values } = parseArgs({ args: rest, options: { email: { type: "string" } }, strict: true });
      if (!values.email) {
        out.error("Say whose password: --email <email>.");
        return 2;
      }
      const password = await readStdin(io.stdin ?? process.stdin, out);
      const database = openDatabase(cfg);
      try {
        const done = await resetPassword(values.email, password);
        if (!done) {
          out.error(`No user with the email ${values.email}.`);
          return 1;
        }
      } finally {
        await database.close();
      }
      out.log(`Password changed for ${values.email}. Every device was signed out.`);
      return 0;
    }
    if (command === "push-test") {
      const { values } = parseArgs({ args: rest, options: { email: { type: "string" } }, strict: true });
      if (!values.email) {
        out.error("Say whose devices: --email <email>.");
        return 2;
      }
      const { vapid, problems } = vapidFromEnv(env);
      if (!vapid) {
        out.error(problems.join("\n") || "Push is off: set the three POLVO_VAPID_* variables.");
        return 2;
      }
      const database = openDatabase(cfg);
      try {
        const res = await pushTest(values.email, vapid);
        if (!res) {
          out.error(`No user with the email ${values.email}.`);
          return 1;
        }
        out.log(
          `Sent to ${res.sent} device${res.sent === 1 ? "" : "s"}; ${res.removed} removed as gone; ${res.failed} refused.`,
        );
        return res.sent > 0 ? 0 : 1;
      } finally {
        await database.close();
      }
    }
    if (command === "db-user-count") {
      if (cfg.kind !== "sqlite") {
        out.error("polvo db-user-count is for a SQLite database; this one is Postgres.");
        return 2;
      }
      out.log(String(sqliteUserCount(cfg.dir)));
      return 0;
    }
    if (command === "db-backup" || command === "db-restore") {
      const { positionals } = parseArgs({ args: rest, allowPositionals: true, strict: true });
      const dir = positionals[0];
      if (!dir || positionals.length > 1) {
        out.error(`Say which folder: polvo ${command} <dir>.`);
        return 2;
      }
      if (cfg.kind !== "sqlite") {
        out.error(`polvo ${command} is for a SQLite database; this one is Postgres, which polvo backup dumps with pg_dump.`);
        return 2;
      }
      if (command === "db-backup") {
        const m = backupSqlite(cfg.dir, dir);
        out.log(`Copied ${plural(m.files.length, "database file")} to ${dir} (each checked; manifest ${dir}/manifest.json).`);
        return 0;
      }
      const r = restoreSqlite(dir, cfg.dir);
      out.log(`Restored ${plural(r.manifest.files.length, "database file")} from ${dir} (backup of ${r.manifest.created}) into ${cfg.dir}.`);
      if (r.previous) out.log(`The database as it was is in ${r.previous}; delete it once you are satisfied.`);
      return 0;
    }
    if (command === "export-settings" || command === "import-settings") {
      const { positionals } = parseArgs({ args: rest, allowPositionals: true, strict: true });
      const file = positionals[0];
      if (!file || positionals.length > 1) {
        out.error(`Say which file: polvo ${command} <file>.`);
        return 2;
      }
      if (command === "export-settings") {
        const database = openDatabase(cfg);
        let bundle: SettingsBundle;
        try {
          bundle = await exportSettingsTo(file);
        } finally {
          await database.close();
        }
        out.log(
          `Settings written to ${file}: ${plural(bundle.landlord.user?.length ?? 0, "user")}, ${plural(bundle.spaces.length, "space")}.`,
        );
        out.log(SETTINGS_FILE_WARNING);
        return 0;
      }
      // A new Postgres database has no tables yet; SQLite migrates its landlord on open.
      if (cfg.kind === "postgres") await migrateAll(cfg.url, { logger: migrateLog(out) });
      const database = openDatabase(cfg);
      let summary: ImportSettingsSummary;
      try {
        summary = await importSettingsFrom(file, env);
      } finally {
        await database.close();
      }
      const rows = Object.entries(summary.rows)
        .map(([table, n]) => `${table} ${n}`)
        .join(", ");
      out.log(`Imported ${plural(summary.users, "user")} and ${plural(summary.spaces, "space")} (${rows || "no rows"}).`);
      out.log(SETTINGS_FILE_WARNING);
      return 0;
    }
    out.error(`Unknown command "${command}".\n\n${USAGE}`);
    return 2;
  } catch (err) {
    if (err instanceof DatabaseLockedError) {
      out.error(
        `The polvo server${err.pid === undefined ? "" : ` (pid ${err.pid})`} has this SQLite database open, and SQLite allows one polvo process at a time. ` +
          `Stop the server, run "polvo ${command}" again, then start the server.`,
      );
      return 1;
    }
    if (err instanceof SqliteBackupError || err instanceof SettingsTransferError) {
      const cause = err.cause instanceof Error ? ` (${err.cause.message})` : "";
      out.error(`${err.message}${cause}`);
      return 1;
    }
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      out.error(`${(err as NodeJS.ErrnoException).path ?? "The file"} already exists: name a new file, or delete the old one first.`);
      return 1;
    }
    out.error(errorMessage(err));
    return 1;
  }
}

// Run directly (`tsx src/ops/cli.ts …`); the bin imports `main` instead.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
