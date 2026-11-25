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
import { randomBytes, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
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
import { dropPrivileges, execCapture, type SpawnFn } from "@polvo/kernel/harness";

import type { EgressProxy } from "../egress/index.js";

/** What the recipe's reader made of the terminal so far. */
export interface LoginView {
  /** The checked sign-in link and the state its code must carry. */
  link: { url: string; state: string } | null;
  /** The CLI waits for the code. */
  awaitingCode: boolean;
  /** The checked token, once printed. Handed to `save`, never kept. */
  token: string | null;
  /** A message for the owner when the screen says it failed. Fixed text, never the CLI's. */
  failure: string | null;
}

export interface LoginReader {
  /** Feeds terminal output (text); answers the view of everything so far. */
  push(chunk: string): LoginView;
}

export interface HarnessLoginRecipe {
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
  /** The pasted code, checked against the link's state. The message never repeats it. */
  checkCode(
    raw: string,
    state: string,
  ): { ok: true; code: string } | { ok: false; message: string };
  /** What to type for a checked code, in order. */
  keystrokes(code: string): string[];
}

export type LoginState =
  "starting" | "waiting" | "checking" | "signed_in" | "failed" | "cancelled" | "expired";

export interface LoginSession {
  id: string;
  state: LoginState;
  /** The sign-in link while the CLI waits for the code; null otherwise. */
  url: string | null;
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
  log: Logger;
  /** Tests. */
  spawnFn?: SpawnFn;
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
   */
  start(
    id: string,
    owner: LoginOwner,
    save: (token: string) => Promise<void>,
  ): Promise<LoginStatus | null>;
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
  child: ChildProcess | null;
  home: string | null;
  grant: { token: string; disposable: Disposable } | null;
  timers: NodeJS.Timeout[];
  save: ((token: string) => Promise<void>) | null;
  /** Resolves when the child is gone, the grant ended and the HOME removed. */
  cleaned: Promise<void>;
  endedAt: number | null;
}

const ENDED: ReadonlySet<LoginState> = new Set(["signed_in", "failed", "cancelled", "expired"]);
const PATH_ENV = { PATH: "/usr/bin:/bin" };
const KILL_GRACE_MS = 2000;

// ignore: not there or not executable is the answer
const exists = (p: string) =>
  access(p, constants.X_OK).then(
    () => true,
    () => false,
  );

export function createHarnessLogin(o: HarnessLoginOptions): HarnessLogin {
  const recipes = new Map(o.recipes.map((r) => [r.id, r]));
  const lives = new Map<string, Live>();
  const now = o.now ?? Date.now;
  const timeoutMs = o.timeoutMs ?? 10 * 60_000;
  const linkTimeoutMs = o.linkTimeoutMs ?? 60_000;
  const finishTimeoutMs = o.finishTimeoutMs ?? 90_000;
  const keepEndedMs = o.keepEndedMs ?? 10 * 60_000;
  const exec = o.ops?.exec ?? execCapture;
  const chownFn = o.ops?.chown ?? ((p: string, uid: number, gid: number) => chown(p, uid, gid));
  const spawnFn: SpawnFn = o.spawnFn ?? ((bin, args, opts) => spawn(bin, args, opts));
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
    const child = l.child;
    if (child && child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      const group = (sig: NodeJS.Signals) => {
        try {
          process.kill(-child.pid!, sig);
        } catch {
          // ignore: already gone
        }
      };
      group("SIGTERM");
      const hard = setTimeout(() => group("SIGKILL"), KILL_GRACE_MS);
      await Promise.race([closed, sleep(KILL_GRACE_MS * 2)]);
      clearTimeout(hard);
    }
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
    l.session = { ...l.session, state, url: null, error };
    l.reader = null;
    l.linkState = null;
    l.save = null;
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

  function onOutput(l: Live, text: string): void {
    if (!l.reader || ENDED.has(l.session.state)) return;
    const view = l.reader.push(text);
    if (view.token) {
      // Only an answer to the code this sign-in sent counts.
      if (l.session.state === "checking") void finish(l, view.token);
      else end(l, "failed", stoppedMessage(l.recipe));
      return;
    }
    if (view.failure) {
      end(l, "failed", view.failure);
      return;
    }
    if (l.session.state === "starting" && view.link && view.awaitingCode) {
      l.linkState = view.link.state;
      l.session = { ...l.session, state: "waiting", url: view.link.url };
      o.log.info(
        { harness: l.recipe.id, session: short(l.session.id) },
        "harness sign-in waits for the code",
      );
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
    const run = dropPrivileges(cmd.bin, cmd.args, o.loginAs);
    const child = spawnFn(run.bin, run.args, {
      env: cmd.env,
      // Not the HOME: the spawn changes folder as polvo, before the drop, and polvo cannot enter it.
      cwd: "/",
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    l.child = child;
    const out = new StringDecoder("utf8");
    const err = new StringDecoder("utf8");
    child.stdout?.on("data", (b: Buffer) => onOutput(l, out.write(b)));
    // `script` writes the terminal to stdout; stderr holds only its own complaints, read the same way.
    child.stderr?.on("data", (b: Buffer) => onOutput(l, err.write(b)));
    child.stdin?.on("error", () => undefined);
    child.on("error", (e: NodeJS.ErrnoException) => {
      o.log.warn(
        { harness: l.recipe.id, code: e.code ?? "unknown" },
        "the sign-in command did not start",
      );
      end(l, "failed", `${l.recipe.name} could not start its sign-in on this server.`);
    });
    child.on("close", () => {
      // A token that arrived with the last bytes is being saved: `finish` ends the sign-in.
      if (l.saving) return;
      if (!ENDED.has(l.session.state)) end(l, "failed", stoppedMessage(l.recipe));
    });
  }

  return {
    ids: () => [...recipes.keys()],

    async status(id, owner) {
      const r = recipes.get(id);
      return r ? statusOf(r, owner) : null;
    },

    async start(id, owner, save) {
      const r = recipes.get(id);
      if (!r) return null;
      if (o.unavailable) throw new HarnessLoginError("unavailable", o.unavailable);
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
      if (l.session.state !== "waiting" || !l.linkState || !l.child?.stdin)
        throw new HarnessLoginError(
          "not_waiting",
          l.session.state === "checking"
            ? "The code is being checked."
            : "That sign-in is not waiting for a code.",
        );
      const checked = r.checkCode(code, l.linkState);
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
      const stdin = l.child.stdin;
      const keys = r.keystrokes(checked.code);
      // One write per keystroke group, a beat apart: a paste and its Enter in one chunk can be
      // read by the terminal app as one paste with a newline in it.
      for (const [i, k] of keys.entries()) {
        if (i > 0) await sleep(150);
        if (ENDED.has(l.session.state)) break;
        stdin.write(k);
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
