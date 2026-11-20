// The fake GitHub's record of what a push asked for: the ref updates of a receive-pack request, and
// whether each was a fast-forward, read from the bare repository after the push.
import { spawnSync } from "node:child_process";
import { gunzipSync } from "node:zlib";

export interface FakeRefUpdate {
  repo: string;
  /** `refs/heads/<branch>`. */
  ref: string;
  /** The tip before; null: the push created the ref. */
  before: string | null;
  /** The tip asked for; null: the push deleted the ref. */
  after: string | null;
  /** The old tip is not an ancestor of the new one (a forced update), or the ref was deleted. */
  forced: boolean;
  /** The ref holds `after` now. */
  applied: boolean;
}

export interface PushCommand {
  before: string;
  after: string;
  ref: string;
}

/** The commands of a receive-pack request: `<old> <new> <ref>` pkt-lines up to the flush. */
export function pushCommands(body: Buffer, gzip: boolean): PushCommand[] {
  let data: Buffer;
  try {
    data = gzip ? gunzipSync(body) : body;
  } catch {
    return [];
  }
  const out: PushCommand[] = [];
  let at = 0;
  while (at + 4 <= data.length) {
    const len = parseInt(data.subarray(at, at + 4).toString("ascii"), 16);
    if (!Number.isFinite(len) || len === 0) break;
    const line = data.subarray(at + 4, at + len).toString("utf8").split("\0")[0]!.trim();
    at += len;
    const c = /^([0-9a-f]{40}) ([0-9a-f]{40}) (refs\/\S+)$/.exec(line);
    if (c) out.push({ before: c[1]!, after: c[2]!, ref: c[3]! });
  }
  return out;
}

/** After the push: each command's update, forced or not, and whether the ref holds it now. */
export function refUpdatesOf(bare: string, repo: string, commands: PushCommand[]): FakeRefUpdate[] {
  const tip = (ref: string) => {
    const r = spawnSync("git", ["--git-dir", bare, "rev-parse", "--verify", "-q", ref], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  return commands.map((c) => {
    const before = /^0+$/.test(c.before) ? null : c.before;
    const after = /^0+$/.test(c.after) ? null : c.after;
    const ff =
      after !== null &&
      (before === null || spawnSync("git", ["--git-dir", bare, "merge-base", "--is-ancestor", before, after]).status === 0);
    return { repo, ref: c.ref, before, after, forced: !ff, applied: tip(c.ref) === after };
  });
}
