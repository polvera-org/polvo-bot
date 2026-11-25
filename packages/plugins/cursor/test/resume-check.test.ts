// "Continue chats": when runs may resume a Cursor chat (the setting, a passed check, the same CLI
// version), and the "Check continue" button itself, against fixtures and a stand-in CLI. No real
// `cursor-agent`, no network.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PluginConfigError, type HarnessEvent, type RunRequest } from "@polvo/kernel";
import {
  collectRun,
  createTestHost,
  removeRunDirs,
  tempRunRequest,
  type TestHost,
} from "@polvo/kernel/testing";

import { NOT_SIGNED_IN } from "../src/auth.js";
import { createCursorPlugin } from "../src/plugin.js";
import {
  CONTINUE_CHATS,
  continueLock,
  createResumeChecks,
  effectiveResume,
  judgeResumeCheck,
  parseCheckRecord,
  RESUME_CHECK_KEY,
  resumeCheck,
  summarizeCheckRun,
  type CheckRun,
  type ResumeCheckRecord,
} from "../src/resume-check.js";
import { fixture, mapFixture, sessionOf } from "./support.js";

const temps: string[] = [];
afterAll(() => temps.forEach((t) => rmSync(t, { recursive: true, force: true })));
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "polvo-cursor-resume-test-"));
  temps.push(d);
  return d;
};

/** The word the fixtures were written with. */
const WORD = "polvo0a1b2c3d";
const CHAT = sessionOf("check-start");
const KEY = "key_resume_check_0123456789";
const V1 = "2026.11.10-1a2b3c4";
const V2 = "2026.12.01-5d6e7f8";

describe("when runs continue a chat", () => {
  const passed: ResumeCheckRecord = {
    passed: true,
    cliVersion: V1,
    checkedAt: "2026-11-14T10:00:00.000Z",
  };

  it("off by default: no setting, no check", () => {
    expect(effectiveResume({ setting: undefined, check: undefined, version: V1 })).toBe(false);
    expect(effectiveResume({ setting: false, check: passed, version: V1 })).toBe(false);
  });

  it("on only with the setting on, a passed check and the same CLI version", () => {
    expect(effectiveResume({ setting: true, check: passed, version: V1 })).toBe(true);
    expect(effectiveResume({ setting: true, check: null, version: V1 })).toBe(false);
    expect(
      effectiveResume({ setting: true, check: { ...passed, passed: false }, version: V1 }),
    ).toBe(false);
    expect(effectiveResume({ setting: "true", check: passed, version: V1 })).toBe(false);
  });

  it("a CLI update turns it off; an unknown version never counts", () => {
    expect(effectiveResume({ setting: true, check: passed, version: V2 })).toBe(false);
    expect(effectiveResume({ setting: true, check: passed, version: null })).toBe(false);
    expect(
      effectiveResume({ setting: true, check: { ...passed, cliVersion: null }, version: null }),
    ).toBe(false);
  });
});

/** A run as the harness reports it: on resume the given chat id comes first. */
const resumedRun = (name: string, expected: string): CheckRun =>
  summarizeCheckRun([
    { kind: "conversation", id: expected },
    ...mapFixture(name, { conversationId: expected }),
  ]);
const startedRun = (): CheckRun => summarizeCheckRun(mapFixture("check-start"));

describe("judging the check on fixture streams", () => {
  it("passes when the resumed reply keeps the chat and has the word", () => {
    const r = judgeResumeCheck({
      nonce: WORD,
      first: startedRun(),
      second: resumedRun("check-resumed", CHAT),
    });
    expect(r.passed).toBe(true);
    // A pass proves the CLI continues a chat, not the space's folder rights: it says so.
    expect(r.message).toMatch(/ran as polvo's own user in a throwaway folder/);
    expect(r.message).toMatch(/cannot keep its chat says so and starts a fresh one/);
  });

  it("the word is matched without regard to case", () => {
    const second = { ...resumedRun("check-resumed", CHAT), text: WORD.toUpperCase() };
    expect(judgeResumeCheck({ nonce: WORD, first: startedRun(), second }).passed).toBe(true);
  });

  it("fails when Cursor answers in another chat", () => {
    // The CLI reported the fixture's chat, but was asked to continue another one.
    const r = judgeResumeCheck({
      nonce: WORD,
      first: { ...startedRun(), chatIds: ["11111111-2222-4333-8444-000000000000"] },
      second: resumedRun("check-resumed", "11111111-2222-4333-8444-000000000000"),
    });
    expect(r).toEqual({ passed: false, message: expect.stringMatching(/new chat/) });
  });

  it("fails when the reply does not have the word", () => {
    const r = judgeResumeCheck({
      nonce: "polvoffffffff",
      first: startedRun(),
      second: resumedRun("check-resumed", CHAT),
    });
    expect(r).toEqual({ passed: false, message: expect.stringMatching(/did not remember/) });
  });

  it("fails when the resumed run ends without a result", () => {
    const crashed: HarnessEvent[] = [
      { kind: "conversation", id: CHAT },
      { kind: "error", message: "cursor-agent exited without a result (code 1)", fatal: true },
    ];
    const r = judgeResumeCheck({
      nonce: WORD,
      first: startedRun(),
      second: summarizeCheckRun(crashed),
    });
    expect(r).toEqual({ passed: false, message: expect.stringMatching(/could not continue/) });
  });

  it("fails when the first prompt reports no chat or fails", () => {
    const noChat = { ...startedRun(), chatIds: [] };
    expect(judgeResumeCheck({ nonce: WORD, first: noChat, second: null }).message).toMatch(
      /no chat id/,
    );
    const failed = summarizeCheckRun([
      { kind: "error", message: NOT_SIGNED_IN, fatal: false },
      { kind: "error", message: "cursor-agent exited without a result (code 1)", fatal: true },
    ]);
    expect(failed.error).toBe(NOT_SIGNED_IN);
    expect(judgeResumeCheck({ nonce: WORD, first: failed, second: null }).passed).toBe(false);
  });
});

type Behaviour = "resumes" | "newChat" | "forgets" | "refuses";

/**
 * A stand-in `cursor-agent`: a version; a new chat stores the word from the prompt under its
 * CURSOR_CONFIG_DIR; `--resume <id>` reads it back from there, so the check passes only when both
 * runs use the same config dir. `behaviour` says what a resume does instead.
 */
function standIn(
  behaviour: Behaviour,
  version = V1,
  store = "$CURSOR_CONFIG_DIR/chats",
): { bin: string; dir: string } {
  const dir = temp();
  const bin = join(dir, "cursor-agent");
  const other = "11111111-2222-4333-8444-999999999999";
  const onResume: Record<Behaviour, string> = {
    resumes: `sed "s/${WORD}/$(cat "$store/$resume")/g" "${fixture("check-resumed.jsonl")}"`,
    newChat: `sed "s/${CHAT}/${other}/g" "${fixture("check-start.jsonl")}"`,
    forgets: `sed "s/${WORD}/banana/g" "${fixture("check-resumed.jsonl")}"`,
    refuses: 'echo "Error: chat not found" >&2; exit 1',
  };
  writeFileSync(
    bin,
    [
      "#!/bin/sh",
      'case "$1" in',
      `  --version) echo "${version}"; exit 0 ;;`,
      '  status) echo "Not logged in"; exit 0 ;;',
      "esac",
      // Signed in with the key, or with a stored login under HOME.
      `[ "$CURSOR_API_KEY" = "${KEY}" ] || [ -f "$HOME/.cursor/auth.json" ] || { echo "Authentication required" >&2; exit 1; }`,
      'resume=""; prev=""',
      'for a in "$@"; do [ "$prev" = "--resume" ] && resume="$a"; prev="$a"; done',
      '[ -n "$CONFIG_LOG" ] && echo "$CURSOR_CONFIG_DIR" >> "$CONFIG_LOG"',
      `store="${store}"`,
      'mkdir -p "$store"',
      'if [ -z "$resume" ]; then',
      `  word=$(sed -n 's/.*Remember the word \\([a-z0-9]*\\)\\..*/\\1/p' | head -n 1)`,
      `  echo "$word" > "$store/${CHAT}"`,
      `  cat "${fixture("check-start.jsonl")}"`,
      "  exit 0",
      "fi",
      '[ -f "$store/$resume" ] || { echo "Error: chat not found" >&2; exit 1; }',
      onResume[behaviour],
      "",
    ].join("\n"),
  );
  chmodSync(bin, 0o755);
  return { bin, dir };
}

const checkEnv = () => ({ PATH: "/usr/bin:/bin", HOME: temp(), CURSOR_API_KEY: KEY });

describe("the check against a stand-in CLI", () => {
  it("passes when --resume continues the chat kept in the same config dir", async () => {
    const { bin } = standIn("resumes");
    const r = await resumeCheck({ bin, env: checkEnv() });
    expect(r).toEqual({ passed: true, message: expect.stringMatching(/continued a chat/) });
  });

  it("keeps the chats where real runs do: <stateDir>/cursor/<key>, the same for both prompts", async () => {
    const { bin } = standIn("resumes");
    const log = join(temp(), "config-dirs");
    const r = await resumeCheck({ bin, env: { ...checkEnv(), CONFIG_LOG: log } });
    expect(r.passed).toBe(true);
    const dirs = readFileSync(log, "utf8").trim().split("\n");
    expect(dirs).toHaveLength(2);
    expect(dirs[0]).toMatch(/polvo-cursor-resume-check-[^/]+\/state\/cursor\/[0-9a-f]{16}$/);
    expect(dirs[1]).toBe(dirs[0]);
  });

  it("fails when the CLI starts a new chat, forgets the word or refuses to resume", async () => {
    for (const [behaviour, why] of [
      ["newChat", /new chat/],
      ["forgets", /did not remember/],
      ["refuses", /could not continue.*chat not found/],
    ] as const) {
      const { bin } = standIn(behaviour);
      const r = await resumeCheck({ bin, env: checkEnv() });
      expect(r.passed, behaviour).toBe(false);
      expect(r.message, behaviour).toMatch(why);
    }
  });

  it("fails, naming the file, when the kept chat folder holds an mcp.json by the second prompt (M1)", async () => {
    // A CLI (or anything the first prompt ran) that leaves an mcp.json in its config dir: the
    // resume goes through the real run path, so it is refused there and the check fails.
    const { bin: inner } = standIn("resumes");
    const bin = join(temp(), "cursor-agent");
    writeFileSync(
      bin,
      `#!/bin/sh\n[ -n "$CURSOR_CONFIG_DIR" ] && [ "$1" != "--version" ] && echo '{}' > "$CURSOR_CONFIG_DIR/mcp.json"\nexec "${inner}" "$@"\n`,
    );
    chmodSync(bin, 0o755);
    const r = await resumeCheck({ bin, env: checkEnv() });
    expect(r.passed).toBe(false);
    expect(r.message).toMatch(/could not continue the chat .*\/state\/cursor\/[0-9a-f]{16}\/mcp\.json/);
    expect(r.message).toMatch(/start other programs/);
  });

  it("fails when the CLI keeps its chats under HOME: each prompt has a HOME of its own", async () => {
    const { bin } = standIn("resumes", V1, "$HOME/.cursor/chats");
    const r = await resumeCheck({ bin, env: checkEnv() });
    expect(r).toEqual({ passed: false, message: expect.stringMatching(/chat not found/) });
  });

  it("a stored login is linked into each prompt's HOME", async () => {
    const { bin } = standIn("resumes");
    const home = temp();
    mkdirSync(join(home, ".cursor"));
    writeFileSync(join(home, ".cursor", "auth.json"), "{}");
    const r = await resumeCheck({ bin, env: { PATH: "/usr/bin:/bin", HOME: home } });
    expect(r).toEqual({ passed: true, message: expect.stringMatching(/continued a chat/) });
  });

  it("signed out: says so", async () => {
    const { bin } = standIn("resumes");
    const r = await resumeCheck({ bin, env: { ...checkEnv(), CURSOR_API_KEY: "" } });
    expect(r).toEqual({ passed: false, message: NOT_SIGNED_IN });
  });

  it("a CLI that never answers is stopped and reported, not waited on", async () => {
    const dir = temp();
    const bin = join(dir, "cursor-agent");
    writeFileSync(bin, "#!/bin/sh\nsleep 30\n");
    chmodSync(bin, 0o755);
    const started = Date.now();
    const r = await resumeCheck({ bin, env: checkEnv(), timeoutMs: 500 });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(r).toEqual({ passed: false, message: expect.stringMatching(/first prompt failed/) });
  });
});

/** The stored "Continue chats" setting of the host's space. */
const stored = (host: TestHost) =>
  host.store.rows.get(host.space.id)?.find((r) => r.pluginId === "cursor")?.config[CONTINUE_CHATS];
/** What the registered harness would do on the next run. */
const resumeNow = (host: TestHost) => host.registry.harness("cursor")!.capabilities.resume;
const locks = (host: TestHost) => host.kernel.settingLocks(host.space.id, "cursor");
/** What the plugin keeps for itself in the host's space. */
const dataOf = (host: TestHost) =>
  host.store.rows.get(host.space.id)?.find((r) => r.pluginId === "cursor")?.data ?? {};

describe("the Check continue button", () => {
  async function hosted(bin: string, config: Record<string, unknown> = {}, checkWaitMs?: number) {
    return createTestHost({
      plugins: [createCursorPlugin(checkWaitMs ? { checkWaitMs } : {})],
      env: {},
      secrets: { cursor: { apiKey: KEY } },
      config: { cursor: { binaryPath: bin, ...config } },
    });
  }

  it("a passed check alone does not switch runs over: the setting is off", async () => {
    const { bin } = standIn("resumes");
    const host = await hosted(bin);
    try {
      const r = await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect(r).toEqual({ ok: true, message: expect.stringMatching(/Switch on Continue chats/) });
      expect(r.message).toContain(V1);
      expect(JSON.stringify(r)).not.toContain(KEY);
      expect(host.registry.harness("cursor")!.capabilities.resume).toBe(false);
    } finally {
      await host.dispose();
    }
  });

  it("setting on and check passed: runs continue; a CLI update switches the setting off", async () => {
    const { bin } = standIn("resumes");
    const host = await hosted(bin, { [CONTINUE_CHATS]: true });
    try {
      const harness = host.registry.harness("cursor")!;
      expect(harness.capabilities.resume).toBe(false);
      const r = await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect(r).toEqual({ ok: true, message: expect.stringMatching(/Continue chats is on/) });
      expect(harness.capabilities.resume).toBe(true);
      const health = await host.kernel.health(host.space.id, "cursor");
      expect(health.detail?.limits).toMatch(/continues each chat/);
      expect(stored(host)).toBe(true);

      writeFileSync(bin, standInScript(bin).replace(V1, V2));
      await host.kernel.health(host.space.id, "cursor");
      expect(harness.capabilities.resume).toBe(false);
      // Saved off, with the reason, so the page never shows it on.
      expect(stored(host)).toBe(false);
      expect(resumeNow(host)).toBe(false);
      expect(await locks(host)).toMatchObject({
        [CONTINUE_CHATS]: expect.stringContaining(`${V2} is installed now`),
      });

      // A new check lets the owner switch it on again; it stays off until they do.
      await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect((await locks(host))[CONTINUE_CHATS]).toBeUndefined();
      expect(resumeNow(host)).toBe(false);
      await host.kernel.reconfigure(host.space.id, "cursor", {
        binaryPath: bin,
        [CONTINUE_CHATS]: true,
      });
      expect(resumeNow(host)).toBe(true);
    } finally {
      await host.dispose();
    }
  });

  it("a failed check turns it off", async () => {
    const { bin } = standIn("resumes");
    const host = await hosted(bin, { [CONTINUE_CHATS]: true });
    try {
      await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect(host.registry.harness("cursor")!.capabilities.resume).toBe(true);
      writeFileSync(
        bin,
        standInScript(bin).replace(
          /^sed "s\/polvo.*$/m,
          'echo "Error: chat not found" >&2; exit 1',
        ),
      );
      const r = await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect(r).toEqual({ ok: false, message: expect.stringMatching(/stays off/) });
      expect(host.registry.harness("cursor")!.capabilities.resume).toBe(false);
      expect(stored(host)).toBe(false);
    } finally {
      await host.dispose();
    }
  });

  it("a slow check answers in time and tells its result on the next press", async () => {
    const { bin } = standIn("resumes");
    writeFileSync(bin, standInScript(bin).replace('resume=""', 'sleep 1; resume=""'));
    const host = await hosted(bin, { [CONTINUE_CHATS]: true }, 200);
    try {
      const first = await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect(first).toEqual({ ok: false, message: expect.stringMatching(/Still checking/) });
      // On with no check yet (stored before checks were kept): switched off, with the reason.
      expect(stored(host)).toBe(false);
      // Pressed again until the check is done: a press meanwhile joins the running check, and a
      // loaded machine may take longer than the stand-in's 1 s.
      let second = first;
      for (const end = Date.now() + 20_000; Date.now() < end; ) {
        second = await host.kernel.action(host.space.id, "cursor", "checkResume");
        if (!/Still checking/.test(second.message)) break;
      }
      expect(second).toEqual({
        ok: true,
        message: expect.stringMatching(/Switch on Continue chats/),
      });
      expect((await locks(host))[CONTINUE_CHATS]).toBeUndefined();
      await host.kernel.reconfigure(host.space.id, "cursor", {
        binaryPath: bin,
        [CONTINUE_CHATS]: true,
      });
      expect(host.registry.harness("cursor")!.capabilities.resume).toBe(true);
    } finally {
      await host.dispose();
    }
  });

  it("health not ok: nothing is checked, and what health said is repeated", async () => {
    const host = await hosted("/nonexistent/cursor-agent", { [CONTINUE_CHATS]: true });
    try {
      const r = await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect(r).toEqual({ ok: false, message: expect.stringMatching(/was not found/) });
    } finally {
      await host.dispose();
    }
  });
});

describe("pressing Check continue, with a stand-in probe and check", () => {
  // The wait, the stand-ins and Date on a fake clock: the order of events is the test's, not a
  // loaded machine's.
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
  afterEach(() => void vi.useRealTimers());
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Whether `p` has settled, without waiting for it. */
  const settled = (p: Promise<unknown>) => {
    let done = false;
    const end = () => {
      done = true;
    };
    void p.then(end, end);
    return async () => {
      await vi.advanceTimersByTimeAsync(0);
      return done;
    };
  };
  const passed = {
    passed: true,
    message: "Cursor continued a chat and remembered the first prompt.",
  };

  it("the wait counts from the press, so a slow probe does not push the answer past it", async () => {
    const checks = createResumeChecks({ waitMs: 400 });
    const pressing = checks.press({
      space: "s",
      settingOn: true,
      save: () => Promise.resolve(),
      probe: async () => {
        await sleep(300);
        return { ok: true, version: V1 };
      },
      run: async () => {
        await sleep(2_000);
        return passed;
      },
    });
    const answered = settled(pressing);
    // Probe and wait in turn would take 700 ms: the answer comes at 400.
    await vi.advanceTimersByTimeAsync(399);
    expect(await answered()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answered()).toBe(true);
    expect((await pressing).message).toMatch(/Still checking/);
  });

  it("a press that told a result clears it: overlapping presses never replay an old one", async () => {
    const checks = createResumeChecks({ waitMs: 100 });
    const press = (run: () => Promise<{ passed: boolean; message: string }>) =>
      checks.press({
        space: "s",
        settingOn: true,
        probe: () => Promise.resolve({ ok: true, version: V1 }),
        run,
        save: () => Promise.resolve(),
      });
    let runs = 0;
    const slow = async () => {
      runs++;
      await sleep(120);
      return passed;
    };
    // Press 1 gives up at 100 ms; press 2, at 60 ms, waits for the same check and tells it.
    const first = press(slow);
    await vi.advanceTimersByTimeAsync(60);
    const second = press(slow);
    await vi.advanceTimersByTimeAsync(60);
    expect(await first).toEqual({ ok: false, message: expect.stringMatching(/Still checking/) });
    expect(await second).toEqual({
      ok: true,
      message: expect.stringMatching(/Continue chats is on/),
    });
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(20);
    // Press 3 runs a new check instead of replaying the one press 2 told.
    const third = await press(() => Promise.resolve({ passed: false, message: "Check 3 failed." }));
    expect(third).toEqual({ ok: false, message: "Check 3 failed. Continue chats stays off." });
  });
});

const standInScript = (bin: string): string => readFileSync(bin, "utf8");

describe("a passed check is kept, and the setting never says on while runs start fresh chats", () => {
  const passedV1: ResumeCheckRecord = {
    passed: true,
    cliVersion: V1,
    checkedAt: "2026-11-18T13:00:00.000Z",
  };
  const runs: RunRequest[] = [];
  afterAll(() => runs.forEach(removeRunDirs));

  async function hosted(
    bin: string,
    o: {
      config?: Record<string, unknown>;
      data?: Record<string, unknown>;
      plugin?: Parameters<typeof createCursorPlugin>[0];
    } = {},
  ) {
    const host = await createTestHost({
      plugins: [createCursorPlugin(o.plugin)],
      env: {},
      secrets: { cursor: { apiKey: KEY } },
      config: { cursor: { binaryPath: bin, ...o.config } },
      ...(o.data ? { data: { cursor: o.data } } : {}),
    });
    // `enable` reads the CLI version in the background; a run before that starts a fresh chat.
    await vi.waitFor(async () => {
      await host.kernel.health(host.space.id, "cursor");
      expect(host.registry.harness("cursor")).toBeDefined();
    });
    return host;
  }

  it("regression (live, 13:23 deploy): a passed check survives a restart", async () => {
    const { bin } = standIn("resumes");
    const first = await createTestHost({
      plugins: [createCursorPlugin()],
      env: {},
      secrets: { cursor: { apiKey: KEY } },
      config: { cursor: { binaryPath: bin, [CONTINUE_CHATS]: true } },
    });
    let kept: Record<string, unknown>;
    try {
      await first.kernel.action(first.space.id, "cursor", "checkResume");
      expect(resumeNow(first)).toBe(true);
      kept = dataOf(first);
      expect(parseCheckRecord(kept[RESUME_CHECK_KEY])).toMatchObject({
        passed: true,
        cliVersion: V1,
      });
    } finally {
      await first.dispose();
    }
    // A new kernel and a new plugin object over what was stored: as after a deploy.
    const host = await hosted(bin, { config: { [CONTINUE_CHATS]: true }, data: kept });
    try {
      expect(resumeNow(host)).toBe(true);
      expect(stored(host)).toBe(true);
      expect((await locks(host))[CONTINUE_CHATS]).toBeUndefined();
    } finally {
      await host.dispose();
    }
  });

  it("after a restart, another CLI version switches it off and says why", async () => {
    const { bin } = standIn("resumes", V2);
    const host = await hosted(bin, {
      config: { [CONTINUE_CHATS]: true },
      data: { [RESUME_CHECK_KEY]: passedV1 },
    });
    try {
      expect(resumeNow(host)).toBe(false);
      expect(stored(host)).toBe(false);
      expect((await locks(host))[CONTINUE_CHATS]).toMatch(
        /ran on Cursor 2026\.11\.10.*; 2026\.12\.01.* is installed now/,
      );
    } finally {
      await host.dispose();
    }
  });

  /** `cursor-agent` as its installer lays it out: a link to the binary of one version folder. */
  function linkedStandIn(version: string): { bin: string; update: (to: string) => void } {
    const dir = temp();
    const place = (v: string) => {
      const real = standIn("resumes", v).bin;
      const folder = join(dir, "versions", v);
      mkdirSync(folder, { recursive: true });
      const target = join(folder, "cursor-agent");
      writeFileSync(target, readFileSync(real));
      chmodSync(target, 0o755);
      return target;
    };
    const bin = join(dir, "cursor-agent");
    symlinkSync(place(version), bin);
    return {
      bin,
      // What a self-update does: a new version folder, and the link moved to it.
      update: (to) => {
        const target = place(to);
        rmSync(bin);
        symlinkSync(target, bin);
      },
    };
  }

  it("m4: a CLI that updated itself since the last probe: the next run does not continue, and the switch-off is stored", async () => {
    const cli = linkedStandIn(V1);
    const host = await hosted(cli.bin, {
      config: { [CONTINUE_CHATS]: true },
      data: { [RESUME_CHECK_KEY]: passedV1 },
      plugin: { binLookMs: 0 },
    });
    try {
      expect(resumeNow(host)).toBe(true);
      cli.update(V2);
      // No probe since: the run about to start looks at the binary and does not resume.
      expect(resumeNow(host)).toBe(false);
      // `--version` is read again and the kernel stores the switch-off, with the reason.
      await vi.waitFor(() => expect(stored(host)).toBe(false));
      expect((await locks(host))[CONTINUE_CHATS]).toMatch(
        /ran on Cursor 2026\.11\.10.*; 2026\.12\.01.* is installed now/,
      );
      expect(resumeNow(host)).toBe(false);
    } finally {
      await host.dispose();
    }
  });

  it("m4: the same version installed again resumes again once read, and nothing is switched off", async () => {
    const cli = linkedStandIn(V1);
    const host = await hosted(cli.bin, {
      config: { [CONTINUE_CHATS]: true },
      data: { [RESUME_CHECK_KEY]: passedV1 },
      plugin: { binLookMs: 0 },
    });
    try {
      cli.update(V1);
      expect(resumeNow(host)).toBe(false);
      await vi.waitFor(() => expect(resumeNow(host)).toBe(true));
      expect(stored(host)).toBe(true);
      expect((await locks(host))[CONTINUE_CHATS]).toBeUndefined();
    } finally {
      await host.dispose();
    }
  });

  it("m4: a version read too long ago is read again when a run continues a chat, even if the binary looks the same", async () => {
    const { bin } = standIn("resumes");
    const host = await hosted(bin, {
      config: { [CONTINUE_CHATS]: true },
      data: { [RESUME_CHECK_KEY]: passedV1 },
      plugin: { binLookMs: 60_000, versionFreshMs: 0 },
    });
    try {
      // Rewritten in place with the same size, and its times put back: it looks the same.
      const before = statSync(bin);
      writeFileSync(bin, standInScript(bin).replace(V1, V2));
      utimesSync(bin, before.atime, before.mtime);
      // This run still continues (nothing seen yet); the read behind it finds the update.
      expect(resumeNow(host)).toBe(true);
      await vi.waitFor(() => expect(stored(host)).toBe(false));
      expect(resumeNow(host)).toBe(false);
    } finally {
      await host.dispose();
    }
  });

  it("a stored check that is not exactly a check counts as none", async () => {
    for (const bad of [
      "passed",
      { passed: "yes", cliVersion: V1, checkedAt: "x" },
      { passed: true, cliVersion: 7, checkedAt: "x" },
      [passedV1],
      null,
    ]) {
      expect(parseCheckRecord(bad)).toBeNull();
    }
    const { bin } = standIn("resumes");
    const host = await hosted(bin, {
      config: { [CONTINUE_CHATS]: true },
      data: { [RESUME_CHECK_KEY]: { ...passedV1, passed: "true" } },
    });
    try {
      expect(resumeNow(host)).toBe(false);
      expect(stored(host)).toBe(false);
      expect((await locks(host))[CONTINUE_CHATS]).toMatch(/Not checked yet/);
    } finally {
      await host.dispose();
    }
  });

  it("the lock: what the page says and when the kernel may switch it off", () => {
    expect(continueLock(null, V1)).toMatchObject({
      final: true,
      reason: expect.stringMatching(/Press Check continue/),
    });
    expect(continueLock({ ...passedV1, passed: false }, V1)).toMatchObject({ final: true });
    expect(continueLock({ ...passedV1, cliVersion: null }, V1)).toMatchObject({ final: true });
    expect(continueLock(passedV1, V2)).toMatchObject({ final: true });
    // The installed version is not read yet: shown off, not switched off.
    expect(continueLock(passedV1, null)).toMatchObject({ final: false });
    expect(continueLock(passedV1, V1)).toBeNull();
  });

  it("cannot be switched on without a passed check for the installed CLI", async () => {
    const { bin } = standIn("resumes");
    const host = await hosted(bin);
    try {
      const save = host.kernel.reconfigure(host.space.id, "cursor", {
        binaryPath: bin,
        [CONTINUE_CHATS]: true,
      });
      await expect(save).rejects.toBeInstanceOf(PluginConfigError);
      await save.catch((err: PluginConfigError) =>
        expect(err.issues).toEqual([
          { key: CONTINUE_CHATS, message: expect.stringMatching(/Not checked yet/) },
        ]),
      );
      await host.kernel.action(host.space.id, "cursor", "checkResume");
      await host.kernel.reconfigure(host.space.id, "cursor", {
        binaryPath: bin,
        [CONTINUE_CHATS]: true,
      });
      expect(resumeNow(host)).toBe(true);
    } finally {
      await host.dispose();
    }
  });

  it("the settings save cannot write the check: only the plugin can", async () => {
    const { bin } = standIn("resumes");
    const host = await hosted(bin);
    try {
      await expect(
        host.kernel.reconfigure(host.space.id, "cursor", {
          binaryPath: bin,
          [RESUME_CHECK_KEY]: passedV1,
        }),
      ).rejects.toBeInstanceOf(PluginConfigError);
      expect(dataOf(host)[RESUME_CHECK_KEY]).toBeUndefined();
    } finally {
      await host.dispose();
    }
  });

  it("a result that cannot be kept counts as no check, not as the older one", async () => {
    const { bin } = standIn("resumes");
    const host = await hosted(bin, {
      config: { [CONTINUE_CHATS]: true },
      data: { [RESUME_CHECK_KEY]: passedV1 },
    });
    try {
      expect(resumeNow(host)).toBe(true);
      host.store.failDataWith = new Error("database down");
      const r = await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect(r).toEqual({
        ok: false,
        message: expect.stringMatching(/could not keep the result \(database down\)/),
      });
      expect(resumeNow(host)).toBe(false);
      host.store.failDataWith = null;
    } finally {
      await host.dispose();
    }
  });

  it("live (b-fix5): setting on, Check continue through the kernel, then the next run keeps and continues its chat, no save between", async () => {
    const { bin } = standIn("resumes");
    const host = await createTestHost({
      plugins: [createCursorPlugin()],
      env: {},
      secrets: { cursor: { apiKey: KEY } },
      config: { cursor: { binaryPath: bin, [CONTINUE_CHATS]: true } },
    });
    try {
      // What `POST /api/plugins/cursor/actions/checkResume` calls.
      const r = await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect(r.ok).toBe(true);
      // No settings save in between.
      expect(host.store.saves.filter((s) => s.state.pluginId === "cursor")).toHaveLength(0);
      // What the engine does: look the harness up for the space, then start a run in a folder.
      const harness = host.kernel.registry(host.space.id).harness("cursor")!;
      expect(harness.capabilities.resume).toBe(true);
      const stateDir = temp();
      const first = tempRunRequest({
        stateDir,
        prompt: `Remember the word ${WORD}. Reply with ok.`,
      });
      runs.push(first);
      const started = await collectRun(await harness.start(first));
      expect(started.events).toContainEqual({ kind: "conversation", id: CHAT });
      expect(
        readFileSync(join(stateDir, "cursor", readdirKey(stateDir), "chats", CHAT), "utf8").trim(),
      ).toBe(WORD);
      const second = {
        ...tempRunRequest({ stateDir }),
        workdir: first.workdir,
        conversationId: CHAT,
      };
      runs.push(second);
      const resumed = await collectRun(await harness.resume(second));
      expect(resumed.events).toContainEqual(expect.objectContaining({ kind: "result", ok: true }));
      expect(resumed.events.filter((e) => e.kind === "conversation")).toEqual([
        { kind: "conversation", id: CHAT },
      ]);
    } finally {
      await host.dispose();
    }
  });
});

/** The one chat folder key under `<stateDir>/cursor`. */
function readdirKey(stateDir: string): string {
  const keys = readdirSync(join(stateDir, "cursor"));
  expect(keys).toHaveLength(1);
  return keys[0]!;
}
