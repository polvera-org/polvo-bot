// What the isolation suites share (design 7.4). They run inside the workspace container, as the
// service user `polvo` with the API's own capabilities (`pnpm test:isolation`), and test the real
// walls through the product's code: the kernel's privilege drop, the workspaces helpers, the
// engine's folder helpers. Outside the container they skip; with POLVO_REQUIRE_ISOLATION=1 they
// fail instead (vitest.shared.ts).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, chown, lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { RunAs, SpaceRef } from "@polvo/kernel";
import { execCapture } from "@polvo/kernel/harness";
import type { ExecResult } from "@polvo/kernel/harness";
import { createWorkspaces } from "@polvo/workspaces";
import type { Workspaces } from "@polvo/workspaces";

import { DEFAULT_ENGINE_CONFIG, Spaces, enginePaths } from "../../src/core/context.js";
import type { SpaceRuntime } from "../../src/core/context.js";
import { ensureHarnessState } from "../../src/runs/harness-state.js";
import { removeRunDir } from "../../src/runs/run-dir.js";
import { inWorkspaceOrFail } from "../../../../vitest.shared.js";

/** True inside the workspace container; false (skip) elsewhere; throws when it is required. */
export const IN_CONTAINER = inWorkspaceOrFail();

/** The container's data folder: the entrypoint made its roots with these modes. */
export const DATA = "/var/lib/polvo";

/** `first-last` uids from the container's env (the API's config parses it for the server). */
const uidPool = (raw: string | undefined): { first: number; last: number } | null => {
  const m = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(raw ?? "");
  return m && Number(m[1]) > 0 && Number(m[2]) >= Number(m[1]) ? { first: Number(m[1]), last: Number(m[2]) } : null;
};
const pool = IN_CONTAINER ? uidPool(process.env.POLVO_AGENT_POOL) : null;
const untrusted = IN_CONTAINER ? uidPool(process.env.POLVO_UNTRUSTED_POOL) : null;
if (IN_CONTAINER && (!pool || pool.last - pool.first < 1))
  throw new Error("POLVO_AGENT_POOL must hold at least two uids for the isolation suites");
if (IN_CONTAINER && (!untrusted || untrusted.last - untrusted.first < 2))
  throw new Error("POLVO_UNTRUSTED_POOL must hold at least three uids for the isolation suites");

const runAs = (uid: number): RunAs => ({ uid, gid: uid });

/** Two spaces' run users (gid = uid, as the API assigns them), and a sandbox slot's. */
export const A = runAs(pool?.first ?? 61001);
export const B = runAs((pool?.first ?? 61001) + 1);
export const UNTRUSTED = runAs(untrusted?.first ?? 62001);
/**
 * A pool uid no other suite runs as: the launcher conformance (privilege-drop.test.ts) sweeps it,
 * which stops every process of that uid, so it must not be one another suite file uses meanwhile.
 */
export const SWEPT = runAs(Math.min((pool?.first ?? 61001) + 4, pool?.last ?? 61008));
/**
 * Another pool uid no other suite runs as, for SWEPT's reason: leftovers.test.ts sweeps it through
 * the engine's guard as a space's run user, while privilege-drop.test.ts sweeps SWEPT meanwhile.
 */
export const LEFTOVER = runAs(Math.min((pool?.first ?? 61001) + 2, pool?.last ?? 61008));
/**
 * A sandbox slot uid no other suite runs as, for SWEPT's reason: sandbox-network.test.ts stops
 * every process of it, while self-test.test.ts runs its sandbox step as UNTRUSTED in another
 * worker meanwhile (a sweep of UNTRUSTED once killed that step with SIGKILL on GitHub CI).
 * Neither UNTRUSTED nor the slot after it, which sandbox-network.test.ts uses as a second slot.
 */
export const UNTRUSTED_SWEPT = runAs(Math.min((untrusted?.first ?? 62001) + 3, untrusted?.last ?? 62004));
/** The last uid of the pool: the firewall matches the whole range, so both ends are checked. */
export const LAST = runAs(pool?.last ?? 61008);
/**
 * The harness installer's check uid (Dockerfile CHECK_UID; the entrypoint passes it to the API as
 * POLVO_HARNESS_CHECK_UID): no space holds it, and the firewall refuses it everything (review M3).
 * The suites run through `docker compose exec`, not the entrypoint, so it is read from the image.
 */
function imageUid(key: "IMAGE_CHECK_UID" | "IMAGE_LOGIN_UID"): number {
  const m = new RegExp(`^${key}=(\\d+)$`, "m").exec(
    readFileSync("/opt/polvo/workspace/image.env", "utf8"),
  );
  if (!m) throw new Error(`/opt/polvo/workspace/image.env has no ${key}: rebuild the image`);
  return Number(m[1]);
}
export const CHECK = runAs(IN_CONTAINER ? imageUid("IMAGE_CHECK_UID") : 60998);
/**
 * The harness sign-in uid (Dockerfile LOGIN_UID; POLVO_HARNESS_LOGIN_UID): "Log in with your
 * Claude account" runs `claude setup-token` as it. The firewall lets it reach the egress proxy only.
 */
export const LOGIN = runAs(IN_CONTAINER ? imageUid("IMAGE_LOGIN_UID") : 60997);

/**
 * A uid the image has (Dockerfile, AGENT_UIDS 61000-61255) but the pool does not: the firewall
 * has no rule for it. The top of the image's range, which `pnpm test:isolation`'s pool never reaches.
 */
export const OUTSIDE_POOL = runAs(61255);

/** 32 hex characters: a space id as its folders are named. */
export const newHex = (): string => randomBytes(16).toString("hex");

/**
 * `bin args` as `who`, through the kernel's one privilege drop (`execCapture` with `runAs`, the
 * same path as a harness probe). Never rejects.
 */
export function as(
  who: RunAs,
  bin: string,
  args: string[],
  o: { cwd?: string } = {},
): Promise<ExecResult> {
  return execCapture(bin, args, {
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C", HOME: "/nonexistent" },
    runAs: who,
    timeoutMs: 15_000,
    cwd: o.cwd ?? "/",
  });
}

/** A shell line as `who` (the run user's own actions inside its folders). */
export const shAs = (who: RunAs, script: string, ...args: string[]) =>
  as(who, "/bin/sh", ["-c", script, "sh", ...args]);

export const exists = (p: string) =>
  lstat(p).then(
    () => true,
    () => false,
  );

/** "Permission denied" from a coreutils tool: what the kernel's DAC check says. */
export const DENIED = /Permission denied/;

/** The workspaces helpers over the container's data folder, as the API builds them. */
export const workspaces: Workspaces = createWorkspaces({ dataDir: DATA });

/** The engine's own space folders helper (`ensureHome`), over the container's data folder. */
const spaces = new Spaces({ ...DEFAULT_ENGINE_CONFIG, dataDir: DATA });

/** The folders of one space (and one run), each holding a file the space's run user wrote. */
export type FolderKind =
  "home" | "harnessState" | "memory" | "scratch" | "checkout" | "mirror" | "runDir";

export interface SpaceFixture {
  hex: string;
  runAs: RunAs;
  runId: string;
  /**
   * Absolute paths. `mirror` and `memory` are the host's, the rest the run user writes into. Null
   * only for `checkout` when `createCheckout` failed (`checkoutError`).
   */
  dirs: Record<FolderKind, string | null>;
  /** A file inside each folder: the run user's, except in the mirror (the host's, shared read-only). */
  files: Record<FolderKind, string | null>;
  /** Why `createCheckout` as the run user failed, or null. */
  checkoutError: string | null;
}

let sourceRepo: Promise<string> | null = null;

/** A small git repository in /tmp for mirrors to clone from, made once per test file. */
function source(): Promise<string> {
  sourceRepo ??= (async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "polvo-isolation-src-"));
    const git = (...a: string[]) =>
      execFileSync("git", a, {
        cwd: dir,
        env: {
          PATH: "/usr/bin:/bin",
          HOME: dir,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@polvo.invalid",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@polvo.invalid",
        },
      });
    git("init", "-q", "-b", "main");
    await writeFile(path.join(dir, "README.md"), "isolation\n");
    git("add", "README.md");
    git("commit", "-q", "-m", "first");
    return dir;
  })();
  return sourceRepo;
}

/** Removes the source repository `buildSpace` made for this file, if any. Call it in `afterAll`. */
export async function removeSource(): Promise<void> {
  const made = sourceRepo;
  sourceRepo = null;
  if (made) await rm(await made, { recursive: true, force: true });
}

/** Writes `body` to `file` as `who`; throws with what the shell said when it cannot. */
export async function writeAs(who: RunAs, file: string, body = "secret\n"): Promise<void> {
  const r = await shAs(
    who,
    'mkdir -p -- "$(dirname -- "$1")" && printf %s "$2" > "$1"',
    file,
    body,
  );
  if (!r.ok) throw new Error(`uid ${who.uid} could not write ${file}: ${r.stderr.trim()}`);
}

/**
 * Builds one space's folders the way the product does, as `who` (gid = uid): its HOME
 * (`Spaces.ensureHome`), harness state (`ensureHarnessState`), memory (`ensureMemory`), a scratch
 * folder (`createScratch`), a workspace mirror and a checkout (`createMirror`, `createCheckout`),
 * and a run folder with a harness folder inside. Where the product makes a folder inline (the
 * mirror's parent in sessions/actions.ts, the run folder in runs/runner.ts) the same calls are
 * repeated here, with the same modes. Then the run user
 * writes a file in each, the way an agent would.
 */
export async function buildSpace(who: RunAs): Promise<SpaceFixture> {
  const hex = newHex();
  const runId = randomUUID();
  const partial = { hex, runId, runAs: who };
  try {
    return await build(who, hex, runId);
  } catch (err) {
    await removeSpace(partial);
    throw err;
  }
}

async function build(who: RunAs, hex: string, runId: string): Promise<SpaceFixture> {
  const p = enginePaths(DATA, hex);
  const rt: SpaceRuntime = {
    space: {
      id: randomUUID(),
      schemaName: `space_${hex}`,
      slug: `iso-${hex.slice(0, 6)}`,
      timezone: "UTC",
    } satisfies SpaceRef,
    hex,
    runAs: who,
    gid: who.gid,
    owner: { userId: "u", name: "Owner", email: "owner@polvo.invalid" },
  };
  const home = await spaces.ensureHome(rt);
  const harnessState = await ensureHarnessState(p.harnessState, who.gid);
  // A harness's own folder inside the state, given to the run's group (harness-state.ts).
  const stateFolder = path.join(harnessState, "cursor");
  await mkdir(stateFolder, { mode: 0o2770 });
  await chown(stateFolder, process.getuid!(), who.gid);
  await chmod(stateFolder, 0o2770);
  const memory = await workspaces.ensureMemory({
    root: p.memoryRoot,
    agentSlug: "polvo",
    gid: who.gid,
    runAs: who,
  });
  const scratch = await workspaces.createScratch({
    path: p.scratch(randomUUID()),
    gid: who.gid,
    runAs: who,
  });
  // The mirror's parent exactly as prepareWorkspace makes it (sessions/actions.ts): host-owned,
  // 0750, the space's group.
  const mirror = p.mirror(randomUUID());
  await mkdir(path.dirname(mirror), { recursive: true, mode: 0o750 });
  await chown(path.dirname(mirror), process.getuid!(), who.gid);
  const made = await workspaces.createMirror({
    source: { kind: "path", path: await source() },
    mirrorPath: mirror,
    gid: who.gid,
  });
  let checkout: string | null = null;
  let checkoutError: string | null = null;
  try {
    const c = await workspaces.createCheckout({
      mirrorPath: mirror,
      checkoutPath: p.checkout(randomUUID()),
      baseBranch: made.defaultBranch,
      slug: `iso-${hex.slice(0, 8)}`,
      runAs: who,
      gid: who.gid,
    });
    checkout = c.checkoutPath;
  } catch (err) {
    checkoutError = err instanceof Error ? err.message : String(err);
  }
  // The run folder exactly as runner.ts makes it (0710, the host's, the space's group), and a
  // folder in it a harness gives the run user (Cursor's config dir, 2770).
  const runDir = p.runDir(runId);
  await mkdir(runDir, { recursive: true, mode: 0o710 });
  await chmod(runDir, 0o710);
  await chown(runDir, process.getuid!(), who.gid);
  const runCfg = path.join(runDir, "cursor-config");
  await mkdir(runCfg, { mode: 0o2770 });
  await chown(runCfg, process.getuid!(), who.gid);
  await chmod(runCfg, 0o2770);

  const dirs: SpaceFixture["dirs"] = {
    home,
    harnessState,
    memory: memory.dir,
    scratch: scratch.path,
    checkout,
    mirror,
    runDir,
  };
  const files: SpaceFixture["files"] = {
    home: path.join(home, ".config", "credentials.json"),
    harnessState: path.join(stateFolder, "chats.db"),
    memory: path.join(memory.dir, "note.md"),
    scratch: path.join(scratch.path, "notes.txt"),
    checkout: checkout && path.join(checkout, "work.txt"),
    mirror: path.join(mirror, "HEAD"),
    // A HOME the run made for itself, 0700, inside the harness folder.
    runDir: path.join(runCfg, "home", "secret"),
  };
  for (const k of ["home", "harnessState", "memory", "scratch", "checkout"] as const) {
    const f = files[k];
    if (f) await writeAs(who, f);
  }
  const r = await shAs(
    who,
    'mkdir -m 0700 -- "$1" && printf secret > "$1/secret" && chmod 0600 "$1/secret"',
    path.dirname(files.runDir!),
  );
  if (!r.ok)
    throw new Error(`the run user could not make its folder in the run folder: ${r.stderr.trim()}`);
  return { hex, runAs: who, runId, dirs, files, checkoutError };
}

/** Every per-space folder of `f` and its run folder, relative to the data folder (as purge names them). */
export function spaceRels(f: Pick<SpaceFixture, "hex" | "runId">): string[] {
  return [
    ...["repos", "checkouts", "scratch", "memory", "agent-home", "harness-state", "policy", "attachments"].map(
      (r) => `${r}/${f.hex}`,
    ),
    `runs/${f.runId}`,
  ];
}

/**
 * Removes what `buildSpace` made, whatever a test left, the way the engine removes a run user's
 * folders: `removeRunDir` for the run folder, `removeDirectory` (contents as the run user) for the
 * folders the run user writes into, then the host's own `rm`. For cleanup; apps/api's isolation
 * suite tests the space purge itself.
 */
export async function removeSpace(f: Pick<SpaceFixture, "hex" | "runId" | "runAs">): Promise<void> {
  for (const rel of spaceRels(f)) {
    const abs = path.join(DATA, rel);
    if (!(await exists(abs))) continue;
    if (rel.startsWith("runs/")) await removeRunDir(abs, f.runAs, true, workspaces);
    else if (!rel.startsWith("repos/") && !rel.startsWith("policy/") && !rel.startsWith("attachments/"))
      await workspaces.removeDirectory({ path: abs, runAs: f.runAs }).catch(() => undefined);
    await rm(abs, { recursive: true, force: true }).catch(() => undefined);
  }
}
