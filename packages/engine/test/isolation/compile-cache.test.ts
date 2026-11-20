// Node's compile cache, for real (dev-harness review M2). Node keeps V8 code cache in
// $TMPDIR/node-compile-cache/<version>-<uid>/ when a tool turns it on (pnpm does), and makes any
// missing folder of that path. In the shared /tmp, the uid that made the parent first could
// pre-create every other uid's folder and decide what their node loads. The entrypoint makes the
// parent root's (0755), the harness env turns the cache off, and a run's TMPDIR is its own
// (`makeRunTmp`): pool uid A can make neither pool uid B nor polvo load a cache A controls.
import { chown, mkdir, stat } from "node:fs/promises";
import path from "node:path";

import { buildHarnessEnv, execCapture } from "@polvo/kernel/harness";
import type { RunAs } from "@polvo/kernel";
import { afterAll, describe, expect, it } from "vitest";

import { makeRunTmp, removeRunDir } from "../../src/runs/run-dir.js";
import { A, B, DATA, DENIED, IN_CONTAINER, exists, newHex, shAs, workspaces } from "./support.js";

const CACHE = "/tmp/node-compile-cache";
const NODE = process.execPath;
/** Turns the cache on as pnpm does, and prints what node decided: status name and folder. */
const ENABLE = [
  "-e",
  'const m=require("node:module");const r=m.enableCompileCache();' +
    "const s=Object.entries(m.constants.compileCacheStatus).find(([,v])=>v===r.status);" +
    "console.log(JSON.stringify({status:s&&s[0],directory:r.directory??null}))",
];

/** `node -e <enable>` as `who` (null: polvo itself) with `env`; the parsed answer. */
async function enableAs(who: RunAs | null, env: Record<string, string>) {
  const r = await execCapture(NODE, ENABLE, {
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/nonexistent", ...env },
    ...(who ? { runAs: who } : {}),
    timeoutMs: 15_000,
    cwd: "/",
  });
  expect(r.error, r.stderr).toBeNull();
  return JSON.parse(r.stdout.trim()) as { status: string; directory: string | null };
}

describe.skipIf(!IN_CONTAINER)("isolation: node's compile cache across uids", () => {
  const runDirs: string[] = [];
  afterAll(async () => {
    for (const d of runDirs) await removeRunDir(d, B, true, workspaces);
  });

  it("/tmp/node-compile-cache is root's, 0755, made by the entrypoint", async () => {
    const st = await stat(CACHE);
    expect(st.isDirectory()).toBe(true);
    expect(st.uid).toBe(0);
    expect(st.mode & 0o777).toBe(0o755);
  });

  it("pool uid A cannot make a cache folder for B or for polvo in it", async () => {
    for (const uid of [B.uid, process.getuid!()]) {
      const target = path.join(CACHE, `${process.version}-planted-${uid}`);
      const r = await shAs(A, 'mkdir -m 0777 -- "$1"', target);
      expect(r.ok).toBe(false);
      expect(r.stderr).toMatch(DENIED);
      expect(await exists(target)).toBe(false);
    }
  });

  it("with the shared /tmp, neither B nor polvo gets a cache folder (node runs without one)", async () => {
    for (const who of [B, null]) {
      const r = await enableAs(who, { TMPDIR: "/tmp" });
      expect(r.status).toBe("FAILED");
    }
  });

  it("a harness child's env turns the cache off", async () => {
    const env = buildHarnessEnv({ home: "/nonexistent" });
    const r = await enableAs(B, env);
    expect(r.status).toBe("DISABLED");
  });

  it("a run's TMPDIR is its own: B's cache, if node made one, would sit where A cannot write", async () => {
    const runDir = path.join(DATA, "runs", `isolation-cache-${newHex()}`);
    // As the runner makes it: polvo's, the run's group may enter.
    await mkdir(runDir, { mode: 0o710 });
    await chown(runDir, process.getuid!(), B.gid);
    runDirs.push(runDir);
    const tmp = await makeRunTmp(runDir, B);
    const st = await stat(tmp);
    expect(st.uid).toBe(B.uid);
    expect(st.mode & 0o777).toBe(0o700);
    // As B with the cache allowed (no harness env), node puts it under B's own TMPDIR.
    const r = await enableAs(B, { TMPDIR: tmp });
    expect(r.status).toBe("ENABLED");
    expect(r.directory?.startsWith(`${tmp}/`)).toBe(true);
    const planted = await shAs(A, 'mkdir -p -- "$1/node-compile-cache/x"', tmp);
    expect(planted.ok).toBe(false);
    expect(planted.stderr).toMatch(DENIED);
  });
});
