// `polvo`: host commands for the operator (AUTH-6). Password reset happens here, on the host,
// never through the web: whoever can run this already owns the machine.
//
//   polvo migrate                          landlord + every space schema, to current
//   polvo reset-password --email <email>   new password from stdin; signs out every device
//
// Development: `pnpm --filter @polvo/api polvo <command>` with DATABASE_URL in the environment.
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { account, closePool, createPool, getUserByEmail, migrateAll, session, withLandlordDb } from "@polvo/db";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";

export const USAGE = `Usage: polvo <command>

Commands:
  migrate                         Apply database migrations (landlord and every space).
  reset-password --email <email>  Set a new password, read from stdin. Signs out every device.

Environment: DATABASE_URL.`;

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
