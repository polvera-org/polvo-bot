// "Continue chats": whether a space's Cursor runs may continue a chat with `--resume <chatId>`.
// Off in code (CURSOR_VERIFIED_FEATURES), because no run in development has shown it. The owner
// proves it on the installed CLI with the "Check continue" button (`resumeCheck`), then switches
// the setting on. A check counts only for the CLI version it ran on, so an update turns it off.
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HarnessEvent, RunHandle, RunRequest } from "@polvo/kernel";
import { createRunWatchdog } from "@polvo/kernel/harness";

import { hasKeyEnv, NOT_SIGNED_IN } from "./auth.js";
import { linkSignIn } from "./files.js";
import { createCursorHarness } from "./harness.js";
import { homeExecFiles, homeExecRefused } from "./permissions.js";
import { CHAT_MISMATCH } from "./stream.js";

/** The plugin setting that lets runs continue a Cursor chat, once a check has passed. */
export const CONTINUE_CHATS = "continueChats";

/** What the last "Check continue" found in a space. */
export interface ResumeCheckRecord {
  passed: boolean;
  /** The CLI version the check ran on (read by the probe just before); null when unreadable. */
  cliVersion: string | null;
  /** ISO time. */
  checkedAt: string;
}

/**
 * Runs continue a chat only when the owner switched "Continue chats" on, the last check passed,
 * and it passed on the CLI version installed now. A CLI update turns it off until checked again.
 */
export function effectiveResume(o: {
  setting: unknown;
  check: ResumeCheckRecord | null | undefined;
  version: string | null;
}): boolean {
  return (
    o.setting === true &&
    o.check?.passed === true &&
    o.check.cliVersion !== null &&
    o.check.cliVersion === o.version
  );
}

/** What one run of the check came back with. */
export interface CheckRun {
  /** The chat ids the run reported, in order (on resume, the given one first). */
  chatIds: string[];
  /** The CLI reported another chat than the one it was asked to continue. */
  otherChat: boolean;
  ok: boolean;
  text: string;
  /** The fatal error, or the failed result's text. */
  error: string | null;
}

export function summarizeCheckRun(events: HarnessEvent[]): CheckRun {
  const run: CheckRun = { chatIds: [], otherChat: false, ok: false, text: "", error: null };
  for (const ev of events) {
    if (ev.kind === "conversation") run.chatIds.push(ev.id);
    else if (ev.kind === "error" && ev.message.startsWith(CHAT_MISMATCH)) run.otherChat = true;
    // Comes before the kernel's fatal "exited without a result", and says more.
    else if (ev.kind === "error" && ev.message === NOT_SIGNED_IN) run.error = NOT_SIGNED_IN;
    else if (ev.kind === "error" && ev.fatal) run.error ??= ev.message;
    else if (ev.kind === "result") {
      run.ok = ev.ok;
      run.text = ev.text;
      if (!ev.ok) run.error ??= ev.text || ev.stopReason || "failed";
    }
  }
  return run;
}

export interface ResumeCheckResult {
  passed: boolean;
  message: string;
}

/**
 * Whether the second run continued the first one's chat: it reported the first run's chat id and
 * no other, and its answer has the word only the first prompt carried.
 */
export function judgeResumeCheck(o: {
  nonce: string;
  first: CheckRun;
  second: CheckRun | null;
}): ResumeCheckResult {
  const fail = (message: string): ResumeCheckResult => ({ passed: false, message });
  if (!o.first.ok) return fail(`The first prompt failed (${o.first.error ?? "no result"}).`);
  const chatId = o.first.chatIds[0];
  if (!chatId) return fail("Cursor reported no chat id for the first prompt.");
  const second = o.second;
  if (!second) return fail("The second prompt did not run.");
  if (second.otherChat || second.chatIds.some((id) => id !== chatId))
    return fail("Cursor answered in a new chat instead of continuing the first one.");
  if (!second.ok)
    return fail(`Cursor could not continue the chat (${second.error ?? "no result"}).`);
  if (!second.text.toLowerCase().includes(o.nonce.toLowerCase()))
    return fail("Cursor continued the chat but did not remember the word from the first prompt.");
  return { passed: true, message: "Cursor continued a chat and remembered the first prompt." };
}

export const resumeCheckFirstPrompt = (nonce: string): string =>
  `Remember the word ${nonce}. Reply with ok.`;
export const RESUME_CHECK_SECOND_PROMPT =
  "What word did I ask you to remember? Reply with the word only.";

/** How long each of the check's two prompts may take. */
export const RESUME_CHECK_RUN_MS = 60_000;

/** Reads a run to its end and stops the process when it outlives `timeoutMs`. Never throws. */
export async function readRun(handle: RunHandle, timeoutMs: number): Promise<HarnessEvent[]> {
  const events: HarnessEvent[] = [];
  const watchdog = createRunWatchdog(
    { timeoutMs, idleTimeoutMs: timeoutMs },
    () => void handle.cancel(1_000).catch(() => undefined),
  );
  try {
    for await (const ev of handle.events) {
      watchdog.touch();
      events.push(ev);
    }
    await handle.exit;
  } finally {
    watchdog.stop();
  }
  if (watchdog.expired)
    events.push({
      kind: "error",
      message: `cursor-agent gave no answer within ${Math.round(timeoutMs / 1000)}s`,
      fatal: true,
    });
  return events;
}

/**
 * The check: does `--resume <chatId>` continue a chat on this CLI? Two prompts through the harness
 * itself with resume on, in an empty temporary folder with no shell and no writes allowed. The
 * first asks the model to remember a random word; the second resumes the chat the first reported
 * and asks for it. The chats are kept where real runs keep them with resume on (`configDirFor`:
 * `<HOME>/.polvo/cursor/<sha256(workdir)[:16]>`), under a throwaway HOME, and everything is
 * removed afterwards. Only run when the owner asks.
 *
 * Each prompt runs with a HOME of its own (the sign-in linked in, as for a run with polvo's
 * tools, `files.ts`), the config dir staying the same. A run with tools gets a fresh HOME every
 * time, so the check passes only if the CLI keeps its chats in CURSOR_CONFIG_DIR/CURSOR_DATA_DIR
 * and not under HOME (unverified on 2026.11.10). A CLI that keeps them under HOME fails it, and
 * "Continue chats" stays off instead of silently starting each run over.
 */
export async function resumeCheck(o: {
  bin: string;
  env: Record<string, string>;
  /** Tests pass a fixed word; otherwise a random one. */
  nonce?: string;
  timeoutMs?: number;
}): Promise<ResumeCheckResult> {
  // Each prompt gets a HOME of its own, so the harness's own check (F1) would only see that one.
  // The HOME a run would otherwise use is checked here, before anything is made.
  if (o.env.HOME) {
    const starters = await homeExecFiles(o.env.HOME);
    if (starters.length) return { passed: false, message: homeExecRefused(starters) };
  }
  const root = await mkdtemp(join(tmpdir(), "polvo-cursor-resume-check-"));
  const nonce = o.nonce ?? `polvo${randomBytes(4).toString("hex")}`;
  const timeoutMs = o.timeoutMs ?? RESUME_CHECK_RUN_MS;
  try {
    const [workdir, home, firstRunDir, secondRunDir] = ["work", "home", "run-1", "run-2"].map(
      (name) => join(root, name),
    ) as [string, string, string, string];
    for (const dir of [workdir, home, firstRunDir, secondRunDir]) await mkdir(dir);
    // The env of one prompt: its own HOME, with a stored login linked from the probe's HOME.
    const ownHome = async (name: string): Promise<Record<string, string>> => {
      const runHome = join(root, name);
      await mkdir(runHome);
      if (!hasKeyEnv(o.env) && o.env.HOME) await linkSignIn(o.env.HOME, runHome, { runAs: null });
      return { ...o.env, HOME: runHome };
    };
    const harness = createCursorHarness({ bin: o.bin, features: { resume: true } });
    const first: RunRequest = {
      runId: "resume-check-1",
      prompt: resumeCheckFirstPrompt(nonce),
      attachments: [],
      workdir,
      home,
      runDir: firstRunDir,
      conversationId: null,
      model: null,
      instructions: "",
      skills: [],
      mcp: null,
      permission: "read",
      network: false,
      env: await ownHome("home-1"),
      limits: {
        timeoutMs,
        idleTimeoutMs: timeoutMs,
        maxTurns: 1,
        maxCostMicrousd: 0,
        killGraceMs: 1_000,
      },
      priorCostMicrousd: 0,
      runAs: null,
    };
    const started = summarizeCheckRun(await readRun(await harness.start(first), timeoutMs));
    const chatId = started.ok ? started.chatIds[0] : undefined;
    const resumed = chatId
      ? summarizeCheckRun(
          await readRun(
            await harness.resume({
              ...first,
              runId: "resume-check-2",
              runDir: secondRunDir,
              env: await ownHome("home-2"),
              prompt: RESUME_CHECK_SECOND_PROMPT,
              conversationId: chatId,
            }),
            timeoutMs,
          ),
        )
      : null;
    const result = judgeResumeCheck({ nonce, first: started, second: resumed });
    const signedOut = started.error === NOT_SIGNED_IN || resumed?.error === NOT_SIGNED_IN;
    return signedOut ? { passed: false, message: NOT_SIGNED_IN } : result;
  } catch (err) {
    return {
      passed: false,
      message: `The check could not run (${err instanceof Error ? err.message : String(err)}).`,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Under the kernel's 30s action deadline, counted from the press, so the probe is inside it: a
 * longer check answers on the next press.
 */
export const CHECK_WAIT_MS = 25_000;

type CheckOutcome = ResumeCheckResult & {
  version: string | null;
  /** The probe failed: nothing was checked or recorded, and what it said is told as is. */
  probeFailed?: true;
};
type Probe = { ok: true; version: string | null } | { ok: false; message: string };

/** What a check's messages call its setting and its button. */
export interface CheckLabels {
  setting: string;
  button: string;
}

const CONTINUE_LABELS: CheckLabels = { setting: "Continue chats", button: "Check continue" };

function checkMessage(r: CheckOutcome, settingOn: boolean, l: CheckLabels): string {
  if (r.probeFailed) return r.message;
  if (!r.passed) return `${r.message} ${l.setting} stays off.`;
  if (r.version === null)
    return `${r.message} polvo could not read the Cursor CLI version, so ${l.setting} stays off.`;
  return settingOn
    ? `${r.message} ${l.setting} is on for Cursor ${r.version}.`
    : `${r.message} Switch on ${l.setting} to use it with Cursor ${r.version}.`;
}

const failure = (err: unknown): ResumeCheckResult => ({
  passed: false,
  message: `The check could not run (${err instanceof Error ? err.message : String(err)}).`,
});

/**
 * The checks of every space, for one plugin instance. Kept in memory: plugins have no store of
 * their own (the kernel saves only settings), so after a restart runs start fresh chats until the
 * check is run again. A settings save rebuilds a space's scope, not this. "Check tools"
 * (mcp-check.ts) keeps its own instance, with its own labels.
 */
export function createResumeChecks(o: { waitMs?: number; labels?: CheckLabels } = {}) {
  const labels = o.labels ?? CONTINUE_LABELS;
  const records = new Map<string, ResumeCheckRecord>();
  const running = new Map<string, Promise<CheckOutcome>>();
  // A check's result until a press tells it: set by the check itself, once, before any press
  // can see the result, so a press that tells it always clears it (no late callback re-adds it).
  const untold = new Map<string, CheckOutcome>();
  const tell = (space: string, r: CheckOutcome, settingOn: boolean) => {
    if (untold.get(space) === r) untold.delete(space);
    return { ok: r.passed, message: checkMessage(r, settingOn, labels) };
  };

  return {
    record: (space: string): ResumeCheckRecord | undefined => records.get(space),

    /**
     * The "Check continue" button: `probe` first (as the test prompt does), then `run`, and the
     * result recorded with the version the probe read. Answers within `waitMs` of the press,
     * probe included; a check still running then goes on, and the next press tells its result.
     */
    async press(p: {
      space: string;
      settingOn: boolean;
      probe: () => Promise<Probe>;
      run: () => Promise<ResumeCheckResult>;
    }): Promise<{ ok: boolean; message: string }> {
      const pressed = Date.now();
      const late = untold.get(p.space);
      if (late && !running.has(p.space)) return tell(p.space, late, p.settingOn);
      let pending = running.get(p.space);
      if (!pending) {
        const mine: Promise<CheckOutcome> = (async (): Promise<CheckOutcome> => {
          const probed = await p
            .probe()
            .catch((err: unknown): Probe => ({ ok: false, message: failure(err).message }));
          if (!probed.ok)
            return { passed: false, message: probed.message, version: null, probeFailed: true };
          const { version } = probed;
          const r = await p.run().catch(failure);
          records.set(p.space, {
            passed: r.passed,
            cliVersion: version,
            checkedAt: new Date().toISOString(),
          });
          return { ...r, version };
        })().then((r) => {
          if (running.get(p.space) === mine) running.delete(p.space);
          // Only a real result waits for the next press; a failed probe is simply tried again.
          if (!r.probeFailed) untold.set(p.space, r);
          return r;
        });
        running.set(p.space, mine);
        pending = mine;
      }
      let timer: NodeJS.Timeout | undefined;
      const left = Math.max(0, (o.waitMs ?? CHECK_WAIT_MS) - (Date.now() - pressed));
      const waited = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), left);
      });
      const done = await Promise.race([pending, waited]);
      clearTimeout(timer);
      if (done) return tell(p.space, done, p.settingOn);
      return {
        ok: false,
        message: `Still checking: Cursor is slow to answer. Press ${labels.button} again in a minute for the result.`,
      };
    },
  };
}
