// The home, chat-store, runDir and config-dir denies must reach files several folders down under
// every reading of Cursor's globs: 2025.09.12 turns each `*` into `.*` over the whole path, a
// minimatch-style glob (possible on 2026.x) stops `*` at `/` and lets only `**` cross folders,
// and minimatch without its `dot` option also skips names starting with `.`.
import { describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";

import { cursorPermissions } from "../src/permissions.js";

const escape = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** 2025.09.12: each `*` is `.*` over the whole path. */
function regexStyle(glob: string): RegExp {
  return new RegExp(`^${glob.split("*").map(escape).join(".*")}$`);
}

/** Minimatch-style: `**` crosses folders, `*` stops at `/`. Dot segments are matched like any other. */
function minimatchStyle(glob: string): RegExp {
  const body = glob
    .split("**")
    .map((part) => part.split("*").map(escape).join("[^/]*"))
    .join(".*");
  return new RegExp(`^${body}$`);
}

/** One path segment against one pattern segment (no `**`): `*` never matches a `/`. */
function segmentMatches(pattern: string, segment: string): boolean {
  // Without `dot`, a dot name is matched only by a pattern that starts with a literal `.`.
  if (segment.startsWith(".") && !pattern.startsWith(".")) return false;
  return new RegExp(`^${pattern.split("*").map(escape).join("[^/]*")}$`).test(segment);
}

/**
 * Minimatch-style without `dot`: as `minimatchStyle`, but neither `*` nor `**` matches a segment
 * that starts with `.`; a literal `.` in the pattern does.
 */
function minimatchNoDotStyle(glob: string): { test: (path: string) => boolean } {
  const pat = glob.split("/");
  const match = (p: number, s: number, segs: string[]): boolean => {
    if (p === pat.length) return s === segs.length;
    if (pat[p] === "**") {
      // Zero or more segments, none of them a dot name.
      for (let k = s; k <= segs.length; k++) {
        if (match(p + 1, k, segs)) return true;
        if (k < segs.length && segs[k]!.startsWith(".")) return false;
      }
      return false;
    }
    return s < segs.length && segmentMatches(pat[p]!, segs[s]!) && match(p + 1, s + 1, segs);
  };
  return { test: (path) => match(0, 0, path.split("/")) };
}

const STYLES = {
  "2025 regex": regexStyle,
  minimatch: minimatchStyle,
  "minimatch without dot": minimatchNoDotStyle,
} as const;

/** The deny rules of one kind (`Read` or `Write`) whose glob matches `path` under `style`. */
function deniedBy(
  deny: string[],
  kind: "Read" | "Write",
  path: string,
  style: keyof typeof STYLES,
): string[] {
  const prefix = `${kind}(`;
  return deny
    .filter((r) => r.startsWith(prefix) && r.endsWith(")"))
    .filter((r) => STYLES[style](r.slice(prefix.length, -1)).test(path));
}

const home = "/srv/polvo/homes/sp";
const devHome = "/Users/dev";
const runDir = "/srv/polvo/run/r1";
const stateDir = "/srv/polvo/harness-state/sp";
const configDir = `${stateDir}/cursor/aaaa`;

function rules(permission: RunRequest["permission"]): string[] {
  const req = {
    workdir: "/srv/polvo/work/s1",
    runDir,
    home,
    stateDir,
    env: {},
    permission,
    network: false,
  } as unknown as RunRequest;
  return cursorPermissions({ req, skillsDir: null, configDir, home: devHome }).deny;
}

const READ_AND_WRITE = [
  `${home}/.polvo/cursor/bbbbbbbbbbbbbbbb/chats/0123456789abcdef/11111111-2222/store.db`,
  `${stateDir}/cursor/bbbbbbbbbbbbbbbb/chats/0123456789abcdef/11111111-2222/store.db`,
  `${configDir}/chats/0123456789abcdef/11111111-2222/store.db`,
  `${home}/.config/gh/hosts.yml`,
  `${home}/.config/gcloud/legacy_credentials/me/adc.json`,
  `${home}/.aws/sso/cache/token.json`,
  `${home}/.claude/projects/x/session.jsonl`,
  `${home}/.cursor/chats/a/b/store.db`,
  `${home}/.ssh/keys/id_ed25519`,
  `${devHome}/.config/gh/hosts.yml`,
  `${devHome}/Library/Keychains/x/login.keychain-db`,
];
const WRITE_ONLY = [`${runDir}/cursor-skills/a/SKILL.md`, `${configDir}/projects/p/state.json`];
/** Dot names inside the denied folders: what minimatch without `dot` skips for `*` and `**`. */
const DOT_READ_AND_WRITE = [
  `${home}/.claude/.credentials.json`,
  `${home}/.config/gh/.hosts.yml`,
  `${home}/.config/gh/.cache/token`,
  `${home}/.polvo/cursor/bbbbbbbbbbbbbbbb/chats/0123456789abcdef/11111111-2222/.store.db-wal`,
  `${home}/.polvo/cursor/bbbbbbbbbbbbbbbb/.state/x.json`,
  `${stateDir}/cursor/bbbbbbbbbbbbbbbb/chats/0123456789abcdef/11111111-2222/.store.db-wal`,
  `${stateDir}/cursor/bbbbbbbbbbbbbbbb/.state/x.json`,
  `${devHome}/.claude/.credentials.json`,
];
const DOT_WRITE_ONLY = [`${runDir}/cursor-skills/a/.hidden`, `${configDir}/.cli/state.json`];

describe("deny rules reach nested files under both glob readings", () => {
  for (const style of Object.keys(STYLES) as (keyof typeof STYLES)[]) {
    for (const permission of ["edit", "read"] as const) {
      it(`${style}, ${permission}: nested credentials and stored chats are denied to Read and Write`, () => {
        const deny = rules(permission);
        for (const p of READ_AND_WRITE) {
          expect(deniedBy(deny, "Read", p, style), `Read ${p}`).not.toEqual([]);
          expect(deniedBy(deny, "Write", p, style), `Write ${p}`).not.toEqual([]);
        }
      });

      it(`${style}, ${permission}: nested files of the runDir and the config dir are denied to Write`, () => {
        const deny = rules(permission);
        for (const p of WRITE_ONLY)
          expect(deniedBy(deny, "Write", p, style), `Write ${p}`).not.toEqual([]);
      });
    }

    it(`${style}: dot files and dot folders under the denied folders are denied`, () => {
      const deny = rules("edit");
      for (const p of DOT_READ_AND_WRITE) {
        expect(deniedBy(deny, "Read", p, style), `Read ${p}`).not.toEqual([]);
        expect(deniedBy(deny, "Write", p, style), `Write ${p}`).not.toEqual([]);
      }
      for (const p of DOT_WRITE_ONLY)
        expect(deniedBy(deny, "Write", p, style), `Write ${p}`).not.toEqual([]);
    });

    it(`${style}: the checkout itself is not denied to Read`, () => {
      expect(deniedBy(rules("edit"), "Read", "/srv/polvo/work/s1/src/deep/a.ts", style)).toEqual(
        [],
      );
    });
  }

  it("the chat store needs the `/**` rules under minimatch: `/*` alone does not reach a chat", () => {
    const chat = `${stateDir}/cursor/aaaa/chats/0123/11111111/store.db`;
    const without = rules("edit").filter((r) => !r.endsWith("/**)"));
    expect(deniedBy(without, "Read", chat, "minimatch")).toEqual([]);
    expect(deniedBy(without, "Read", chat, "2025 regex")).not.toEqual([]);
  });

  it("the credentials file needs the dot rules under minimatch without dot", () => {
    const creds = `${home}/.claude/.credentials.json`;
    const dotRule = /\/(\*\*\/)?\.\*(\/\*\*)?\)$/;
    const without = rules("edit").filter((r) => !dotRule.test(r));
    expect(deniedBy(without, "Read", creds, "minimatch without dot")).toEqual([]);
    expect(deniedBy(without, "Read", creds, "minimatch")).not.toEqual([]);
  });
});
