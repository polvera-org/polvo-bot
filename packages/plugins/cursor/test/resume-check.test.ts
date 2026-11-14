// "Continue chats": when runs may resume a Cursor chat (the setting, a passed check, the same CLI
// version), and the "Check continue" button itself, against fixtures and a stand-in CLI. No real
// `cursor-agent`, no network.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { HarnessEvent } from "@polvo/kernel";
import { createTestHost } from "@polvo/kernel/testing";

import { NOT_SIGNED_IN } from "../src/auth.js";
import { createCursorPlugin } from "../src/plugin.js";
import {
  CONTINUE_CHATS,
  createResumeChecks,
  effectiveResume,
  judgeResumeCheck,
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

  it("setting on and check passed: runs continue; a CLI update turns it off until checked again", async () => {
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

      writeFileSync(bin, standInScript(bin).replace(V1, V2));
      await host.kernel.health(host.space.id, "cursor");
      expect(harness.capabilities.resume).toBe(false);

      await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect(harness.capabilities.resume).toBe(true);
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
      await new Promise((r) => setTimeout(r, 3_000));
      const second = await host.kernel.action(host.space.id, "cursor", "checkResume");
      expect(second).toEqual({ ok: true, message: expect.stringMatching(/Continue chats is on/) });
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
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const passed = {
    passed: true,
    message: "Cursor continued a chat and remembered the first prompt.",
  };

  it("the wait counts from the press, so a slow probe does not push the answer past it", async () => {
    const checks = createResumeChecks({ waitMs: 400 });
    const started = Date.now();
    const r = await checks.press({
      space: "s",
      settingOn: true,
      probe: async () => {
        await sleep(300);
        return { ok: true, version: V1 };
      },
      run: async () => {
        await sleep(2_000);
        return passed;
      },
    });
    expect(r.message).toMatch(/Still checking/);
    // Probe and wait in turn would take 700 ms.
    expect(Date.now() - started).toBeLessThan(600);
  });

  it("a press that told a result clears it: overlapping presses never replay an old one", async () => {
    const checks = createResumeChecks({ waitMs: 100 });
    const press = (run: () => Promise<{ passed: boolean; message: string }>) =>
      checks.press({
        space: "s",
        settingOn: true,
        probe: () => Promise.resolve({ ok: true, version: V1 }),
        run,
      });
    let runs = 0;
    const slow = async () => {
      runs++;
      await sleep(120);
      return passed;
    };
    // Press 1 gives up at 100 ms; press 2, at 60 ms, waits for the same check and tells it.
    const first = press(slow);
    await sleep(60);
    const second = await press(slow);
    expect(await first).toEqual({ ok: false, message: expect.stringMatching(/Still checking/) });
    expect(second).toEqual({ ok: true, message: expect.stringMatching(/Continue chats is on/) });
    expect(runs).toBe(1);
    await sleep(20);
    // Press 3 runs a new check instead of replaying the one press 2 told.
    const third = await press(() => Promise.resolve({ passed: false, message: "Check 3 failed." }));
    expect(third).toEqual({ ok: false, message: "Check 3 failed. Continue chats stays off." });
  });
});

const standInScript = (bin: string): string => readFileSync(bin, "utf8");
