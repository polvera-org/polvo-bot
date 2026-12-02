// Signing a harness CLI in from the app (the workspace container): the owner presses "Log in",
// this process runs the CLI's own sign-in command (Claude Code: `claude setup-token`) in a
// terminal, shows the owner the link it prints, writes back the code the owner pastes, and hands
// the long-lived token it prints to `save` (the API stores it as the plugin's secret, exactly as a
// pasted one). The CLI-specific part (command, screen reader, code check) is the recipe's; the API
// builds it from the plugin.
//
// The walls (each one is an acceptance criterion of the step, see deploy/workspace/README.md):
// - The child runs as the reserved sign-in uid (`loginAs`, the image's `polvo-harness-login`),
//   never a space's, never polvo. Its env is the recipe's, built from nothing: no secret, no host
//   variable. HOME and TMPDIR are one fresh folder made by this process in `homeRoot` (0711) and
//   handed to that uid; emptied by the uid itself (`find -delete`, which follows no link) and
//   removed with `rmdir` afterwards, never a recursive delete by polvo of what another uid wrote.
// - Its network is the egress proxy with a grant of its own: network off, the recipe's hosts
//   only (polvo.nft lets the sign-in uid reach 127.0.0.1:4422 and nothing else).
// - One sign-in at a time on the server (one uid): a second owner is told to wait; the same owner
//   pressing again gets the running one. Every end (success, failure, cancel, the time limit, the
//   child dying) kills the uid's processes, ends the grant and removes the HOME.
// - The token and the code exist only in this module's locals and the child's terminal. The
//   terminal's output is read by the recipe's reader and never logged, stored or returned; log
//   lines carry the plugin, the session's first characters and the state. A failure the owner
//   reads is one of the recipe's fixed messages, never the CLI's words.
//
// Two kinds of recipe share all of the above:
// - token (Claude Code): the CLI prints a token; `save` stores it as the plugin's secret.
// - file (`kind: "file"`, Codex, Antigravity): the CLI writes a login file into the sign-in HOME.
//   The owner gets the link, and the one-time code to type on the vendor's page when the CLI shows
//   one (the only CLI output ever returned); a code is pasted back only when the recipe takes one.
//   The sign-in is done when the login file is there (polled, as the sign-in uid); it is then moved
//   into the space's harness state folder for runs to link (file.ts), never read by polvo.
import { randomBytes, randomUUID } from "node:crypto";
import {
  access,
  chmod,
  chown,
  constants,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  rmdir,
} from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import { CodedError, sleep } from "@polvo/base";
import type { Disposable, Logger, RunAs } from "@polvo/kernel";
import {
  currentLauncher,
  execCapture,
  launchNetworkOf,
  runIdentity,
  type LaunchExit,
  type LaunchHandle,
  type Launcher,
} from "@polvo/kernel/harness";

import type { EgressProxy } from "../egress/index.js";

import {
  isInnerPath,
  loginFilePresent,
  loginFileStored,
  removeLoginFile,
  removeStateFolder,
  storeLoginFile,
  type SpaceState,
} from "./file.js";

/** What the recipe's reader made of the terminal so far. */
export interface LoginView {
  /** The checked sign-in link and the state its code must carry. */
  link: { url: string; state: string } | null;
  /** The CLI waits for the code. */
  awaitingCode: boolean;
  /** The checked token, once printed. Handed to `save`, never kept. Ignored for a file recipe. */
  token: string | null;
  /** File recipes: the one-time code the owner types on the vendor's page (Codex), shown, never logged. */
  code?: string | null;
  /** A message for the owner when the screen says it failed. Fixed text, never the CLI's. */
  failure: string | null;
}

export interface LoginReader {
  /** Feeds terminal output (text); answers the view of everything so far. */
  push(chunk: string): LoginView;
}

interface LoginRecipeBase {
  /** The plugin id. */
  id: string;
  name: string;
  /** What the CLI may reach through the egress proxy while it signs in. */
  hosts: readonly string[];
  /** The exact command and env: a terminal around the CLI's sign-in command. */
  command(o: { bin: string; home: string; proxyUrl: string | null }): {
    bin: string;
    args: string[];
    env: Record<string, string>;
  };
  reader(): LoginReader;
}

type CheckCode = (
  raw: string,
  state: string,
) => { ok: true; code: string } | { ok: false; message: string };

/** The CLI prints a token, which `save` stores (Claude Code's `setup-token`). */
export interface TokenLoginRecipe extends LoginRecipeBase {
  kind?: "token";
  /** The pasted code, checked against the link's state. The message never repeats it. */
  checkCode: CheckCode;
  /** What to type for a checked code, in order. */
  keystrokes(code: string): string[];
}

/** The CLI writes a login file in the sign-in HOME, which polvo moves into the space's state. */
export interface FileLoginRecipe extends LoginRecipeBase {
  kind: "file";
  /** The login file the CLI writes, relative to the sign-in HOME (`codex-home/auth.json`). */
  file: string;
  /** Where the space keeps it, relative to its harness state folder (`codex/login/auth.json`). */
  store: string;
  /**
   * Folders of the space's state (relative to it) that sign-out empties and removes too: what runs
   * left there that came from the sign-in (Codex's CODEX_HOME, `codex/home`). Absent: only `store`.
   */
  signOutRemoves?: string[];
  /** Present when the CLI waits for a pasted code (Antigravity); absent, nothing is typed (Codex). */
  checkCode?: CheckCode;
  keystrokes?(code: string): string[];
}

export type HarnessLoginRecipe = TokenLoginRecipe | FileLoginRecipe;

/** The code check and keystrokes of a recipe that takes a pasted code; null for one that does not. */
function pasteOf(r: HarnessLoginRecipe): { checkCode: CheckCode; keystrokes: (code: string) => string[] } | null {
  if (r.kind !== "file") return r;
  return r.checkCode && r.keystrokes ? { checkCode: r.checkCode, keystrokes: (c) => r.keystrokes!(c) } : null;
}

export type LoginState =
  "starting" | "waiting" | "checking" | "signed_in" | "failed" | "cancelled" | "expired";

export interface LoginSession {
  id: string;
  state: LoginState;
  /** The sign-in link while the CLI waits for the code; null otherwise. */
  url: string | null;
  /** File recipes: the one-time code to type on the vendor's page, with `url`; null otherwise. */
  code: string | null;
  /** Whether the owner pastes a code back (`submit`); false for a device code sign-in. */
  paste: boolean;
  /** When the sign-in ends on its own, ISO. */
  expiresAt: string;
  /** What went wrong, for the owner; null unless failed. */
  error: string | null;
}

export interface LoginStatus {
  pluginId: string;
  name: string;
  /** False where this server cannot sign in from the app, or while someone else is. */
  available: boolean;
  /** Why not, in a sentence; null when available. */
  reason: string | null;
  /** Whether the CLI is installed where the sign-in runs it. */
  installed: boolean;
  /** The caller's own sign-in, running or just ended; null when there is none. */
  session: LoginSession | null;
}

/** Who started a sign-in: only they see it, send its code or cancel it. */
export interface LoginOwner {
  spaceId: string;
  userId: string;
}

export type HarnessLoginErrorCode =
  "unavailable" | "not_installed" | "busy" | "no_session" | "not_waiting" | "bad_code";

export class HarnessLoginError extends CodedError<HarnessLoginErrorCode> {
  constructor(code: HarnessLoginErrorCode, message: string) {
    super(code, message);
    this.name = "HarnessLoginError";
  }
}

export interface HarnessLoginOptions {
  recipes: HarnessLoginRecipe[];
  /** Why this server does not offer the sign-in (outside the container, no sign-in uid); null: it does. */
  unavailable: string | null;
  /** The reserved sign-in uid. Null runs the child as this process (tests only). */
  loginAs: RunAs | null;
  /** Where the sign-in HOMEs are made: polvo's, 0711 (`<data>/harness-login`). */
  homeRoot: string;
  /** The CLI the sign-in runs (`/opt/polvo-harness/<id>/current/<bin>`); null: none. */
  binPath(id: string): string | null;
  /** Null: no proxy (tests). In the container the API always passes it. */
  egress: Pick<EgressProxy, "grant" | "revoke" | "proxyUrl"> | null;
  /** Kills every process of a uid, as that uid (`killUidProcesses`). */
  stopUid?: (uid: number) => Promise<boolean>;
  /**
   * File recipes: the space's harness state folder (`RunRequest.stateDir`) and its run user, where
   * the login file is kept. Absent: a file sign-in is not offered.
   */
  spaceState?: (spaceId: string) => Promise<SpaceState>;
  log: Logger;
  /** What starts the sign-in's processes. Default: the process's launcher (`currentLauncher()`). */
  launcher?: Launcher;
  ops?: {
    exec?: typeof execCapture;
    chown?: (p: string, uid: number, gid: number) => Promise<void>;
  };
  /** The whole sign-in. Default 10 minutes. */
  timeoutMs?: number;
  /** From the start to the link. Default 60 s. */
  linkTimeoutMs?: number;
  /** From the code to the token. Default 90 s. */
  finishTimeoutMs?: number;
  /** How often a file sign-in looks for the login file. Default 1 s. */
  pollMs?: number;
  /** How long an ended sign-in is still shown to its owner. Default 10 minutes. */
  keepEndedMs?: number;
  now?: () => number;
}

export interface HarnessLogin {
  ids(): string[];
  /** Null for a plugin with no sign-in recipe. */
  status(id: string, owner: LoginOwner): Promise<LoginStatus | null>;
  /**
   * Starts a sign-in (or answers the caller's running one) and returns at once; the link follows
   * in `status`. `save` gets the token; when it throws, the sign-in fails and nothing is kept.
   * A file recipe never calls `save`: once the login file is in the space's state folder it calls
   * `stored` (run the plugin's check), whose failure is logged and does not undo the sign-in.
   */
  start(
    id: string,
    owner: LoginOwner,
    save: (token: string) => Promise<void>,
    stored?: () => Promise<void>,
  ): Promise<LoginStatus | null>;
  /** File recipes: whether the space has a stored login. Null for any other plugin. */
  signedIn(id: string, spaceId: string): Promise<boolean | null>;
  /**
   * File recipes: removes the space's stored login, and empties and removes the recipe's
   * `signOutRemoves` folders. True when there was a login; null for any other plugin. A sign-in of
   * that space still running is not touched: cancel it first.
   */
  signOut(id: string, spaceId: string): Promise<boolean | null>;
  /** Types the checked code into the CLI. Throws `bad_code` with a message, the sign-in still waiting. */
  submit(
    id: string,
    owner: LoginOwner,
    sessionId: string,
    code: string,
  ): Promise<LoginStatus | null>;
  cancel(id: string, owner: LoginOwner, sessionId: string): Promise<LoginStatus | null>;
  /** Resolves once the running sign-in of `id` (if any) has ended and been cleaned up. */
  settled(id: string): Promise<void>;
  /** Ends every sign-in (shutdown). */
  close(): Promise<void>;
}

interface Live {
  recipe: HarnessLoginRecipe;
  owner: LoginOwner;
  session: LoginSession;
  /** Null once ended: nothing of the terminal outlives the sign-in. */
  reader: LoginReader | null;
  /** The `state` of the link shown: the pasted code must end with it. */
  linkState: string | null;
  /** True while `save` runs: the child exiting then is expected. */
  saving: boolean;
  /** The terminal around the CLI, started through the launcher; null until then. */
  child: LaunchHandle | null;
  home: string | null;
  grant: { token: string; disposable: Disposable } | null;
  timers: NodeJS.Timeout[];
  save: ((token: string) => Promise<void>) | null;
  stored: (() => Promise<void>) | null;
  /** The next look for the login file (file recipes). */
  poll: NodeJS.Timeout | null;
  /** Resolves when the child has closed (or never started). */
  closed: Promise<void>;
  /** Resolves when the child is gone, the grant ended and the HOME removed. */
  cleaned: Promise<void>;
  endedAt: number | null;
}

const ENDED: ReadonlySet<LoginState> = new Set(["signed_in", "failed", "cancelled", "expired"]);
const PATH_ENV = { PATH: "/usr/bin:/bin" };
const KILL_GRACE_MS = 2000;
/** A file sign-in: how long the CLI gets to finish writing and exit once its login file is there. */
const FILE_SETTLE_MS = 5000;

// ignore: not there or not executable is the answer
const exists = (p: string) =>
  access(p, constants.X_OK).then(
    () => true,
    () => false,
  );

export function createHarnessLogin(o: HarnessLoginOptions): HarnessLogin {
  for (const r of o.recipes)
    if (r.kind === "file" && (!isInnerPath(r.file) || !isInnerPath(r.store) || !(r.signOutRemoves ?? []).every(isInnerPath)))
      throw new Error(`the ${r.id} sign-in names a login file outside its folder`);
  const recipes = new Map(o.recipes.map((r) => [r.id, r]));
  const lives = new Map<string, Live>();
  const now = o.now ?? Date.now;
  const timeoutMs = o.timeoutMs ?? 10 * 60_000;
  const linkTimeoutMs = o.linkTimeoutMs ?? 60_000;
  const finishTimeoutMs = o.finishTimeoutMs ?? 90_000;
  const pollMs = o.pollMs ?? 1000;
  const keepEndedMs = o.keepEndedMs ?? 10 * 60_000;
  const launcher = o.launcher ?? currentLauncher();
  // Every child of the sign-in, the one-shot file commands too, through the same launcher.
  const exec: typeof execCapture = o.ops?.exec ?? ((bin, args, opts) => execCapture(bin, args, { ...opts, launcher }));
  const chownFn = o.ops?.chown ?? ((p: string, uid: number, gid: number) => chown(p, uid, gid));
  const short = (id: string) => id.slice(0, 8);

  const sameOwner = (a: LoginOwner, b: LoginOwner) =>
    a.spaceId === b.spaceId && a.userId === b.userId;
  const running = (l: Live | undefined): boolean => !!l && !ENDED.has(l.session.state);
  /** The live record of `id`, dropping an ended one that has been shown long enough. */
  const liveOf = (id: string): Live | undefined => {
    const l = lives.get(id);
    if (l && l.endedAt !== null && now() - l.endedAt > keepEndedMs) {
      lives.delete(id);
      return undefined;
    }
    return l;
  };

  async function statusOf(r: HarnessLoginRecipe, owner: LoginOwner): Promise<LoginStatus> {
    const l = liveOf(r.id);
    const bin = o.binPath(r.id);
    const installed = bin ? await exists(bin) : false;
    const theirs = l && !sameOwner(l.owner, owner) && running(l);
    const reason =
      o.unavailable ??
      (theirs
        ? `Someone else is signing ${r.name} in on this server. Try again in a few minutes.`
        : null);
    return {
      pluginId: r.id,
      name: r.name,
      available: reason === null,
      reason,
      installed,
      session: l && sameOwner(l.owner, owner) ? { ...l.session } : null,
    };
  }

  // ── The HOME ────────────────────────────────────────────────────────────────────────────────

  /** Empties a HOME as the sign-in uid (`find -delete` follows no link), then `rmdir` as polvo. */
  async function clearHome(home: string): Promise<void> {
    if (o.loginAs)
      await exec("/usr/bin/find", [home, "-mindepth", "1", "-delete"], {
        env: PATH_ENV,
        runAs: o.loginAs,
        timeoutMs: 30_000,
        cwd: "/",
      });
    // ignore: the rmdir below logs a HOME that was left
    else await rm(home, { recursive: true, force: true }).catch(() => undefined);
    await rmdir(home).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT")
        o.log.warn({ home: path.basename(home), code: err.code }, "a sign-in HOME was left");
    });
  }

  async function freshHome(): Promise<string> {
    await mkdir(o.homeRoot, { recursive: true });
    await chmod(o.homeRoot, 0o711);
    // HOMEs an earlier sign-in could not empty (a crash, a process that kept writing).
    for (const e of await readdir(o.homeRoot)) await clearHome(path.join(o.homeRoot, e));
    const home = await mkdtemp(path.join(o.homeRoot, "home-"));
    await chmod(home, 0o700);
    if (o.loginAs) await chownFn(home, o.loginAs.uid, o.loginAs.gid);
    return home;
  }

  // ── Ending ──────────────────────────────────────────────────────────────────────────────────

  async function killChild(l: Live): Promise<void> {
    // The launcher stops the terminal's whole tree: SIGTERM, SIGKILL after the grace. Waited for
    // at most twice the grace; the uid's sweep below gets whatever is left.
    if (l.child) await Promise.race([l.child.cancel(KILL_GRACE_MS), sleep(KILL_GRACE_MS * 2)]);
    // `script` gives the CLI its own session: the group kill does not reach it. The uid's does.
    if (o.loginAs && o.stopUid) {
      // ignore: not cleared is logged just below
      const cleared = await o.stopUid(o.loginAs.uid).catch(() => false);
      if (!cleared)
        o.log.warn(
          { harness: l.recipe.id },
          "the sign-in user still ran a process after the sign-in",
        );
    }
  }

  async function cleanUp(l: Live): Promise<void> {
    await killChild(l);
    if (l.grant) {
      await l.grant.disposable.dispose();
      o.egress?.revoke(l.grant.token);
      l.grant = null;
    }
    if (l.home) {
      await clearHome(l.home);
      l.home = null;
    }
  }

  function end(l: Live, state: LoginState, error: string | null = null): void {
    if (ENDED.has(l.session.state)) return;
    for (const t of l.timers) clearTimeout(t);
    l.timers = [];
    if (l.poll) clearTimeout(l.poll);
    l.poll = null;
    l.session = { ...l.session, state, url: null, code: null, error };
    l.reader = null;
    l.linkState = null;
    l.save = null;
    l.stored = null;
    l.endedAt = now();
    o.log.info(
      { harness: l.recipe.id, session: short(l.session.id), state },
      "harness sign-in ended",
    );
    l.cleaned = l.cleaned.then(() =>
      cleanUp(l).catch((err: unknown) =>
        o.log.warn(
          // Only the error's kind: a sign-in's error may carry the fresh token, which the
          // redactor does not know yet.
          { harness: l.recipe.id, errKind: err instanceof Error ? err.name : "unknown" },
          "harness sign-in clean-up failed",
        ),
      ),
    );
  }

  const stoppedMessage = (r: HarnessLoginRecipe) =>
    `${r.name} stopped before the sign-in finished, so nothing was saved. Start again to get a new link.`;

  // ── The terminal ────────────────────────────────────────────────────────────────────────────

  async function finish(l: Live, token: string): Promise<void> {
    const save = l.save;
    l.save = null;
    l.reader = null;
    if (!save) return;
    l.saving = true;
    try {
      await save(token);
      l.saving = false;
      end(l, "signed_in");
    } catch (err) {
      l.saving = false;
      // The store's own errors name the slot, never the value; only the error's kind is logged.
      o.log.warn(
        { harness: l.recipe.id, errKind: err instanceof Error ? err.name : "unknown" },
        "the signed-in token was not saved",
      );
      end(
        l,
        "failed",
        `${l.recipe.name} signed in, but polvo could not save the token. Try again, or paste a token instead.`,
      );
    }
  }

  // ── A file sign-in: the login file ─────────────────────────────────────────────────────────

  const loginFile = (l: Live): string | null =>
    l.recipe.kind === "file" && l.home ? path.join(l.home, l.recipe.file) : null;

  function schedulePoll(l: Live): void {
    if (ENDED.has(l.session.state) || l.saving) return;
    l.poll = setTimeout(() => {
      l.poll = null;
      void lookForFile(l);
    }, pollMs);
  }

  async function lookForFile(l: Live): Promise<void> {
    const file = loginFile(l);
    if (!file || ENDED.has(l.session.state) || l.saving) return;
    if (await loginFilePresent({ file, loginAs: o.loginAs, exec })) await finishFile(l);
    else schedulePoll(l);
  }

  /** The login file is there: once the CLI is done with it, into the space's state folder. */
  async function finishFile(l: Live): Promise<void> {
    const r = l.recipe;
    const file = loginFile(l);
    if (r.kind !== "file" || !file || l.saving || ENDED.has(l.session.state)) return;
    l.saving = true;
    if (l.poll) clearTimeout(l.poll);
    l.poll = null;
    await Promise.race([l.closed, sleep(FILE_SETTLE_MS)]);
    const stored = l.stored;
    try {
      if (ENDED.has(l.session.state)) return;
      if (!o.spaceState) throw new Error("no space state folder for a file sign-in");
      const state = await o.spaceState(l.owner.spaceId);
      await storeLoginFile({ src: file, state, store: r.store, loginAs: o.loginAs, launcher, chown: chownFn });
    } catch (err) {
      // The error names paths and exit codes; the login file's content never reaches it.
      o.log.warn({ harness: r.id, err }, "the signed-in login file was not kept");
      end(l, "failed", `${r.name} signed in, but polvo could not keep the sign-in. Try again.`);
      return;
    } finally {
      l.saving = false;
    }
    end(l, "signed_in");
    if (stored)
      await stored().catch((err: unknown) =>
        o.log.warn({ harness: r.id, err }, "the plugin check after a sign-in failed"),
      );
  }

  /** The CLI exited by itself: signed in when it left its login file, else failed. */
  async function closedFile(l: Live): Promise<void> {
    const file = loginFile(l);
    if (file && (await loginFilePresent({ file, loginAs: o.loginAs, exec }))) await finishFile(l);
    else end(l, "failed", stoppedMessage(l.recipe));
  }

  function onOutput(l: Live, text: string): void {
    if (!l.reader || ENDED.has(l.session.state)) return;
    const view = l.reader.push(text);
    const file = l.recipe.kind === "file";
    if (view.token && !file) {
      // Only an answer to the code this sign-in sent counts.
      if (l.session.state === "checking") void finish(l, view.token);
      else end(l, "failed", stoppedMessage(l.recipe));
      return;
    }
    if (view.failure) {
      end(l, "failed", view.failure);
      return;
    }
    const paste = pasteOf(l.recipe) !== null;
    if (l.session.state === "starting" && view.link && (view.awaitingCode || !paste)) {
      l.linkState = view.link.state;
      l.session = {
        ...l.session,
        state: "waiting",
        url: view.link.url,
        code: file ? (view.code ?? null) : null,
      };
      o.log.info(
        { harness: l.recipe.id, session: short(l.session.id) },
        "harness sign-in waits for the code",
      );
      if (file) schedulePoll(l);
    }
  }

  async function launch(l: Live, bin: string): Promise<void> {
    if (o.loginAs && o.stopUid && !(await o.stopUid(o.loginAs.uid)))
      throw new Error("the sign-in user still runs a process");
    l.home = await freshHome();
    if (ENDED.has(l.session.state)) return; // cancelled while the HOME was made
    let proxyUrl: string | null = null;
    if (o.egress) {
      const token = randomBytes(32).toString("hex");
      const disposable = o.egress.grant(token, {
        runId: `sign-in:${l.recipe.id}:${short(l.session.id)}`,
        network: "off",
        allow: [...l.recipe.hosts],
      });
      l.grant = { token, disposable };
      proxyUrl = o.egress.proxyUrl(token);
    }
    const cmd = l.recipe.command({ bin, home: l.home, proxyUrl });
    const child = launcher.spawn({
      label: `sign-in:${l.recipe.id}`,
      argv: [cmd.bin, ...cmd.args],
      env: cmd.env,
      // Not the HOME: the local launcher changes folder as polvo, before the drop, and polvo
      // cannot enter it.
      cwd: "/",
      as: runIdentity(o.loginAs),
      folders: [{ path: l.home, mode: "rw" }],
      // The egress proxy with the sign-in's own grant, and nothing else.
      network: proxyUrl ? launchNetworkOf({ HTTPS_PROXY: proxyUrl }) : { kind: "none" },
      stdin: "open",
      // `script` writes the terminal to stdout; stderr holds only its own complaints, read the same way.
      stderr: "merge",
    });
    l.child = child;
    const onExit = (exit: LaunchExit): void => {
      if (exit.spawnError || exit.unavailable) {
        o.log.warn(
          { harness: l.recipe.id, code: exit.spawnError ?? "unavailable" },
          "the sign-in command did not start",
        );
        end(l, "failed", `${l.recipe.name} could not start its sign-in on this server.`);
        return;
      }
      // A token that arrived with the last bytes is being saved: `finish` ends the sign-in.
      if (l.saving || ENDED.has(l.session.state)) return;
      if (l.recipe.kind === "file") void closedFile(l);
      else end(l, "failed", stoppedMessage(l.recipe));
    };
    // The exit is read once every byte of the terminal went to the reader: a token printed just
    // before the CLI exits is seen first.
    const read = (async () => {
      const out = new StringDecoder("utf8");
      for await (const b of child.stdout) onOutput(l, out.write(Buffer.from(b)));
      return child.exit;
    })();
    // ignore: a reader that threw is logged, and ends the sign-in, just below
    l.closed = read.then(
      () => undefined,
      () => undefined,
    );
    void read.then(onExit, (err: unknown) => {
      // A reader that threw: the sign-in cannot follow the terminal any more.
      o.log.warn(
        { harness: l.recipe.id, errKind: err instanceof Error ? err.name : "unknown" },
        "the sign-in reader failed",
      );
      end(l, "failed", stoppedMessage(l.recipe));
    });
  }

  return {
    ids: () => [...recipes.keys()],

    async status(id, owner) {
      const r = recipes.get(id);
      return r ? statusOf(r, owner) : null;
    },

    async start(id, owner, save, stored) {
      const r = recipes.get(id);
      if (!r) return null;
      if (o.unavailable) throw new HarnessLoginError("unavailable", o.unavailable);
      if (r.kind === "file" && !o.spaceState)
        throw new HarnessLoginError("unavailable", `Signing ${r.name} in from this page is not offered on this server.`);
      const bin = o.binPath(id);
      if (!bin || !(await exists(bin)))
        throw new HarnessLoginError(
          "not_installed",
          `${r.name} is not installed on this server yet. Install it first.`,
        );
      // Whatever the last one left is cleaned before a new one starts (one uid, one HOME root).
      const prior = liveOf(id);
      if (prior && !running(prior)) await prior.cleaned;
      // No await from here to `lives.set`: two presses at once cannot start two.
      const current = liveOf(id);
      if (current && running(current)) {
        if (sameOwner(current.owner, owner)) return statusOf(r, owner);
        throw new HarnessLoginError(
          "busy",
          `Someone else is signing ${r.name} in on this server. Try again in a few minutes.`,
        );
      }
      const session: LoginSession = {
        id: randomUUID(),
        state: "starting",
        url: null,
        code: null,
        paste: pasteOf(r) !== null,
        expiresAt: new Date(now() + timeoutMs).toISOString(),
        error: null,
      };
      const l: Live = {
        recipe: r,
        owner,
        session,
        reader: r.reader(),
        linkState: null,
        saving: false,
        child: null,
        home: null,
        grant: null,
        timers: [],
        save,
        stored: stored ?? null,
        poll: null,
        closed: Promise.resolve(),
        cleaned: Promise.resolve(),
        endedAt: null,
      };
      lives.set(id, l);
      o.log.info({ harness: id, session: short(session.id) }, "harness sign-in started");
      l.timers.push(
        setTimeout(
          () =>
            end(
              l,
              "expired",
              "The sign-in took too long, so it was stopped. Start again to get a new link.",
            ),
          timeoutMs,
        ),
        setTimeout(() => {
          if (l.session.state === "starting")
            end(
              l,
              "failed",
              `${r.name} did not show a sign-in link in time. Try again, or paste a token instead.`,
            );
        }, linkTimeoutMs),
      );
      l.cleaned = launch(l, bin).catch((err: unknown) => {
        o.log.warn(
          { harness: id, err },
          "harness sign-in did not start",
        );
        end(l, "failed", `${r.name} could not start its sign-in on this server.`);
      });
      return statusOf(r, owner);
    },

    async submit(id, owner, sessionId, code) {
      const r = recipes.get(id);
      if (!r) return null;
      const l = liveOf(id);
      if (!l || !sameOwner(l.owner, owner) || l.session.id !== sessionId)
        throw new HarnessLoginError(
          "no_session",
          "That sign-in is over. Start again to get a new link.",
        );
      const paste = pasteOf(r);
      if (!paste)
        throw new HarnessLoginError("not_waiting", "That sign-in takes no code here: enter it on the sign-in page.");
      if (l.session.state !== "waiting" || !l.linkState || !l.child)
        throw new HarnessLoginError(
          "not_waiting",
          l.session.state === "checking"
            ? "The code is being checked."
            : "That sign-in is not waiting for a code.",
        );
      const checked = paste.checkCode(code, l.linkState);
      if (!checked.ok) throw new HarnessLoginError("bad_code", checked.message);
      l.session = { ...l.session, state: "checking", url: null };
      l.timers.push(
        setTimeout(() => {
          if (l.session.state === "checking")
            end(
              l,
              "failed",
              "The sign-in did not finish in time, so nothing was saved. Start again to get a new link.",
            );
        }, finishTimeoutMs),
      );
      const child = l.child;
      const keys = paste.keystrokes(checked.code);
      // One write per keystroke group, a beat apart: a paste and its Enter in one chunk can be
      // read by the terminal app as one paste with a newline in it.
      for (const [i, k] of keys.entries()) {
        if (i > 0) await sleep(150);
        if (ENDED.has(l.session.state)) break;
        child.write(k);
      }
      o.log.info({ harness: id, session: short(l.session.id) }, "harness sign-in code sent");
      return statusOf(r, owner);
    },

    async cancel(id, owner, sessionId) {
      const r = recipes.get(id);
      if (!r) return null;
      const l = liveOf(id);
      if (!l || !sameOwner(l.owner, owner) || l.session.id !== sessionId)
        throw new HarnessLoginError("no_session", "That sign-in is over.");
      end(l, "cancelled");
      return statusOf(r, owner);
    },

    async signedIn(id, spaceId) {
      const r = recipes.get(id);
      if (!r || r.kind !== "file" || !o.spaceState) return null;
      return loginFileStored(await o.spaceState(spaceId), r.store);
    },

    async signOut(id, spaceId) {
      const r = recipes.get(id);
      if (!r || r.kind !== "file" || !o.spaceState) return null;
      const state = await o.spaceState(spaceId);
      const had = await removeLoginFile(state, r.store);
      for (const rel of r.signOutRemoves ?? []) await removeStateFolder(state, rel, exec);
      o.log.info({ harness: r.id, had }, "harness sign-in removed");
      return had;
    },

    async settled(id) {
      const l = lives.get(id);
      if (!l) return;
      while (!ENDED.has(l.session.state)) await sleep(20);
      await l.cleaned;
    },

    async close() {
      for (const l of lives.values()) end(l, "cancelled");
      await Promise.all([...lives.values()].map((l) => l.cleaned));
    },
  };
}
