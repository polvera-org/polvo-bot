// `polvo`: host commands for the operator (AUTH-6). Password reset happens here, on the host,
// never through the web: whoever can run this already owns the machine.
//
//   polvo migrate                          landlord + every space, to current
//   polvo reset-password --email <email>   new password from stdin; signs out every device
//   polvo vapid-keys                       a fresh Web Push key pair, as env lines
//   polvo push-test --email <email>        a test notification to every device of that user
//   polvo verify                           the running API tests its walls again, line by line
//
// Development: `pnpm --filter @polvo/api polvo <command>` with POLVO_DB (or DATABASE_URL) in the
// environment.
import { lstat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { DatabaseLockedError, dbConfigFrom, getUserByEmail, migrateAll, openDatabase, resetPasswordHash } from "@polvo/db";
import type { DbConfig } from "@polvo/db";
import type { Logger } from "@polvo/kernel";
import type { PushTestResultDto } from "@polvo/shared";
import { hashPassword } from "better-auth/crypto";

import { createIsolationSelfTest, isWorkspaceContainer } from "@polvo/engine";

import { vapidFromEnv } from "../config.js";
import { askIsolation, opsSocketPath, reportLines } from "./isolation.js";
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

Environment: POLVO_DB (or DATABASE_URL, or POLVO_DATA_DIR for SQLite there); push-test also needs POLVO_VAPID_PUBLIC_KEY,
POLVO_VAPID_PRIVATE_KEY and POLVO_VAPID_SUBJECT; verify needs POLVO_DATA_DIR and runs as the
API's own user.`;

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
 * `polvo verify`. When the running API's ops socket is there it is asked, whatever this process's
 * own environment says, and the API's own answer is printed (src/ops/isolation.ts says why the
 * checks are not run here). That is how an operator runs it: `docker compose exec -u polvo
 * workspace node /opt/polvo/current/apps/api/bin/polvo.mjs verify` gets the container's
 * environment, not the API's, so POLVO_WORKSPACE (exported by the entrypoint to the API alone) is
 * missing (foundation review m2). Without a socket the local decision stands: where the self-test
 * does not apply (isolation none, or not the workspace container) it says so without asking
 * anyone, since the API opens its socket only where it applies.
 * Exit 0: every line passed. 1: a line failed, or not applicable. 2: no answer.
 */
export async function verify(env: Env, out: Out, o: { timeoutMs?: number } = {}): Promise<number> {
  const dataDir = env.POLVO_DATA_DIR?.trim();
  const socket = dataDir ? opsSocketPath(dataDir) : null;
  if (!socket || !(await present(socket))) {
    const isolation = env.POLVO_ISOLATION?.trim() === "none" ? "none" : "users";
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
    out.error(err instanceof Error ? err.message : String(err));
    return 2;
  }
  for (const l of reportLines(r)) {
    if (r.passed) out.log(l);
    else out.error(l);
  }
  return r.passed ? 0 : 1;
}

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
    out.error(err instanceof Error ? err.message : String(err));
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
      const { spaces } = await migrateAll(cfg.url);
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
    out.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

// Run directly (`tsx src/ops/cli.ts …`); the bin imports `main` instead.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
