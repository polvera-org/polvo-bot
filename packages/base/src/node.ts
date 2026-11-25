// @polvo/base/node: helpers that need node builtins. Never imported by browser code.
import { createHash } from "node:crypto";
import { lstat, stat } from "node:fs/promises";

/**
 * Whether something is at `p`: `lstat` (a dangling symlink counts), or `stat` with `follow` (the
 * link's target must exist). Any error, a permission error included, gives false.
 */
export function exists(p: string, o: { follow?: boolean } = {}): Promise<boolean> {
  return (o.follow ? stat(p) : lstat(p)).then(
    () => true,
    () => false, // ignore: "not there" is the answer this function gives
  );
}

/** Whether `err` is a node system error, and when codes are given, one with one of those codes. */
export function isErrno(err: unknown, ...codes: string[]): err is NodeJS.ErrnoException {
  if (!(err instanceof Error)) return false;
  const code = (err as NodeJS.ErrnoException).code;
  if (typeof code !== "string") return false;
  return codes.length === 0 || codes.includes(code);
}

/** The SHA-256 of `data` as lower-case hex. For one-shot hashes; stream larger inputs yourself. */
export const sha256Hex = (data: string | Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");
