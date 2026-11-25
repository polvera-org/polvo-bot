// What the plugin knows about the installed `cursor-agent`: the version it read, from which binary,
// and the watch that notices a self-update before that version is trusted again.
import { realpathSync, statSync } from "node:fs";

/**
 * What the plugin last learnt about the installed CLI, shared by the harness a space registers and
 * the ones its health checks build: each probe records the version it read.
 */
export interface CursorCli {
  version: string | null;
  /**
   * Where `version` was read: the resolved binary, what it looked like just before (`binIdentity`)
   * and when. `cursor-agent` updates itself, so the plugin looks at the binary again before it
   * trusts `version`. Null: nothing was read yet (or the version was given).
   */
  seen: CliSeen | null;
}

export interface CliSeen {
  bin: string;
  id: string | null;
  at: number;
}

export const createCursorCli = (
  version: string | null = null,
  seen: CliSeen | null = null,
): CursorCli => ({ version, seen });

/**
 * What the installed binary looks like now: its real path (a self-update moves the symlink to a
 * new version folder), inode, size and change time. Two stat calls, no process. Null when the
 * binary cannot be read.
 */
export function binIdentity(bin: string): string | null {
  try {
    const real = realpathSync(bin);
    const s = statSync(real);
    return `${real}:${s.ino}:${s.size}:${s.mtimeMs}`;
  } catch {
    // ignore: a binary that cannot be read has no identity (null), as documented
    return null;
  }
}

/** How long one look at the binary counts (the `resume` getter is read several times per run). */
export const BIN_LOOK_MS = 2000;
/** A `--version` read older than this is done again, in the background, when a run continues a chat. */
export const VERSION_FRESH_MS = 60_000;

export interface VersionWatch<C> {
  /** The version, unless the binary changed since it was read: then null, and read again. */
  versionOf(cli: CursorCli, ctx: C): string | null;
  /** Reads the version again in the background when the last read is older than `freshMs`. */
  refreshIfOld(cli: CursorCli, ctx: C): void;
}

/**
 * `cursor-agent` updates itself, and the version is otherwise learnt only from probes. Before the
 * version counts (a run that would continue a chat, the lock the page shows) the binary is looked
 * at again: two stat calls, at most every `lookMs`. Another binary than the one the version came
 * from: the version is unknown at once (nothing resumes, the page shows off) and `read` runs
 * again; `changed` is called when it answers with another version (the plugin asks the kernel to
 * settle the lock). One read at a time per CLI record.
 */
export function createVersionWatch<C>(o: {
  read: (ctx: C) => Promise<{ version: string | null; seen: CliSeen } | null>;
  changed: (ctx: C, from: string | null, to: string | null) => void;
  lookMs?: number | undefined;
  freshMs?: number | undefined;
  now?: () => number;
}): VersionWatch<C> {
  const lookMs = o.lookMs ?? BIN_LOOK_MS;
  const freshMs = o.freshMs ?? VERSION_FRESH_MS;
  const now = o.now ?? Date.now;
  const lookedAt = new WeakMap<CursorCli, number>();
  const reading = new WeakSet<CursorCli>();

  const reread = (cli: CursorCli, ctx: C) => {
    if (reading.has(cli)) return;
    reading.add(cli);
    const before = cli.version;
    void o
      .read(ctx)
      .then((r) => {
        if (r) {
          cli.version = r.version;
          cli.seen = r.seen;
        }
        if (cli.version !== before) o.changed(ctx, before, cli.version);
      })
      .catch(() => undefined) // ignore: the version stays as it was; the next look reads again
      .finally(() => reading.delete(cli));
  };

  return {
    versionOf(cli, ctx) {
      const seen = cli.seen;
      if (!seen) return cli.version;
      const t = now();
      if (t - (lookedAt.get(cli) ?? 0) >= lookMs) {
        lookedAt.set(cli, t);
        if (binIdentity(seen.bin) !== seen.id) {
          cli.version = null;
          reread(cli, ctx);
        }
      }
      return cli.version;
    },
    refreshIfOld(cli, ctx) {
      if (cli.seen && now() - cli.seen.at >= freshMs) reread(cli, ctx);
    },
  };
}
