// The home, chat-store, runDir and config-dir denies must reach files several folders down under
// both readings of Cursor's globs: 2025.09.12 turns each `*` into `.*` over the whole path, a
// minimatch-style glob (possible on 2026.x) stops `*` at `/` and lets only `**` cross folders.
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

const STYLES = { "2025 regex": regexStyle, minimatch: minimatchStyle } as const;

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
const configDir = `${home}/.polvo/cursor/aaaa`;

function rules(permission: RunRequest["permission"]): string[] {
  const req = {
    workdir: "/srv/polvo/work/s1",
    runDir,
    home,
    env: {},
    permission,
    network: false,
  } as unknown as RunRequest;
  return cursorPermissions({ req, skillsDir: null, configDir, home: devHome }).deny;
}

const READ_AND_WRITE = [
  `${home}/.polvo/cursor/bbbbbbbbbbbbbbbb/chats/0123456789abcdef/11111111-2222/store.db`,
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

    it(`${style}: the checkout itself is not denied to Read`, () => {
      expect(deniedBy(rules("edit"), "Read", "/srv/polvo/work/s1/src/deep/a.ts", style)).toEqual(
        [],
      );
    });
  }

  it("the chat store needs the `/**` rules under minimatch: `/*` alone does not reach a chat", () => {
    const chat = `${home}/.polvo/cursor/aaaa/chats/0123/11111111/store.db`;
    const without = rules("edit").filter((r) => !r.endsWith("/**)"));
    expect(deniedBy(without, "Read", chat, "minimatch")).toEqual([]);
    expect(deniedBy(without, "Read", chat, "2025 regex")).not.toEqual([]);
  });
});
