// `polvo`: host commands for the operator (AUTH-6). Password reset happens here, on the host,
// never through the web: whoever can run this already owns the machine.
//
//   polvo migrate                          landlord + every space schema, to current
//   polvo reset-password --email <email>   new password from stdin; signs out every device
//   polvo vapid-keys                       a fresh Web Push key pair, as env lines
//   polvo push-test --email <email>        a test notification to every device of that user
//
// Development: `pnpm --filter @polvo/api polvo <command>` with DATABASE_URL in the environment.
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { account, closePool, createPool, getUserByEmail, migrateAll, session, withLandlordDb } from "@polvo/db";
import type { Logger } from "@polvo/kernel";
import type { PushTestResultDto } from "@polvo/shared";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";

import { vapidFromEnv } from "../config.js";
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

Environment: DATABASE_URL; push-test also needs POLVO_VAPID_PUBLIC_KEY,
POLVO_VAPID_PRIVATE_KEY and POLVO_VAPID_SUBJECT.`;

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
  const user = await withLandlordDb((db) => getUserByEmail(db, email));
  if (!user) return false;
  const hash = await hashPassword(password);
  await withLandlordDb(async (db) => {
    const updated = await db
      .update(account)
      .set({ password: hash, updatedAt: new Date() })
      .where(and(eq(account.userId, user.id), eq(account.providerId, "credential")))
      .returning({ id: account.id });
    if (updated.length === 0) throw new Error("That user has no password sign-in.");
    await db.delete(session).where(eq(session.userId, user.id));
  });
  return true;
}

/** The settings screen's "Send a test", from the host. Null when there is no such user. */
export async function pushTest(email: string, vapid: VapidKeys): Promise<PushTestResultDto | null> {
  const user = await withLandlordDb((db) => getUserByEmail(db, email));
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
  const url = env.DATABASE_URL?.trim();
  if (!url) {
    out.error("DATABASE_URL is not set.");
    return 2;
  }
  try {
    if (command === "migrate") {
      const { spaces } = await migrateAll(url);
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
      createPool(url);
      try {
        const done = await resetPassword(values.email, password);
        if (!done) {
          out.error(`No user with the email ${values.email}.`);
          return 1;
        }
      } finally {
        await closePool();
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
      createPool(url);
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
        await closePool();
      }
    }
    out.error(`Unknown command "${command}".\n\n${USAGE}`);
    return 2;
  } catch (err) {
    out.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

// Run directly (`tsx src/ops/cli.ts …`); the bin imports `main` instead.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
