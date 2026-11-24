import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";

/** Another live process holds the directory's lock. */
export class DatabaseLockedError extends Error {
  constructor(
    readonly path: string,
    readonly pid: number,
  ) {
    super(
      `another polvo process (pid ${pid}) is using this SQLite database (${path}). ` +
        "SQLite supports one polvo process; stop the other one first.",
    );
    this.name = "DatabaseLockedError";
  }
}

/**
 * One polvo process per SQLite directory: locks, events and the per-file mutex are in-process.
 * The lock is `polvo.db.lock` holding the owner's pid, created with O_EXCL and mode 0600. A lock
 * whose pid is gone is stale and taken over.
 */
export function acquireLock(path: string): () => void {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => {
        try {
          if (readFileSync(path, "utf8").trim() === String(process.pid)) unlinkSync(path);
        } catch {
          // already gone
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const pid = Number(readFileSync(path, "utf8").trim());
      if (Number.isInteger(pid) && pid > 0 && pidAlive(pid))
        throw new DatabaseLockedError(path, pid);
      unlinkSync(path);
    }
  }
  throw new Error(`could not take the SQLite lock ${path}`);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
