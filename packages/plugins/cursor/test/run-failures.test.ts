// What broke Cursor runs on cursor-agent 2026.11.10 ("exited without a result (code 1)"):
// print mode stopping on the workspace-trust prompt, a retired default model ("NonRetriableError:
// Provider Error"), and a failure message that never said why.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { HarnessEvent, RunRequest } from "@polvo/kernel";
import { collectRun, FAKE_CLI_PATH, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { fixedAuth, NOT_SIGNED_IN, type CursorAuth } from "../src/auth.js";
import { buildCursorArgs, createCursorHarness, deepCheck } from "../src/harness.js";
import { CURSOR_VERIFIED_FEATURES } from "../src/harness.js";
import { noResultDetail } from "../src/stream.js";
import { fixture } from "./support.js";

const KEY = "key_runfail_0123456789abcdef";
const made: RunRequest[] = [];
const temps: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "polvo-cursor-runfail-"));
  temps.push(d);
  return d;
};
function req(over: Partial<RunRequest> = {}): RunRequest {
  const r = tempRunRequest(over);
  made.push(r);
  return r;
}

/**
 * A stand-in 2026.11 CLI: `--list-models` prints the real list; a run writes its argv to
 * $ARGV_FILE, then replays $REPLAY (a JSONL fixture) or prints $STDOUT / $STDERR and exits 1.
 */
function cli(): string {
  const bin = join(temp(), "cursor-agent");
  writeFileSync(
    bin,
    [
      "#!/bin/sh",
      `[ "$1" = "--list-models" ] && { cat "${fixture("list-models.txt")}"; exit 0; }`,
      'printf "%s\\n" "$@" > "$ARGV_FILE"',
      "cat > /dev/null",
      '[ -n "$REPLAY" ] && { cat "$REPLAY"; exit 0; }',
      '[ -n "$STDOUT" ] && printf "%s\\n" "$STDOUT"',
      '[ -n "$STDERR" ] && printf "%s\\n" "$STDERR" >&2',
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(bin, 0o755);
  return bin;
}

async function run(
  o: {
    bin?: string;
    auth?: CursorAuth;
    defaultModel?: string;
    model?: string | null;
    env?: Record<string, string>;
  } = {},
): Promise<{ argv: string[]; events: HarnessEvent[] }> {
  const h = createCursorHarness({
    bin: o.bin ?? cli(),
    auth: fixedAuth(o.auth ?? { kind: "apiKey", value: KEY }),
    ...(o.defaultModel ? { defaultModel: o.defaultModel } : {}),
  });
  const r = req({ model: o.model ?? null });
  const argvFile = join(temp(), "argv");
  writeFileSync(argvFile, "");
  Object.assign(r.env, { ARGV_FILE: argvFile, REPLAY: fixture("reply.jsonl") }, o.env);
  const { events } = await collectRun(await h.start(r));
  return { argv: readFileSync(argvFile, "utf8").split("\n").filter(Boolean), events };
}

const notices = (events: HarnessEvent[]) =>
  events
    .filter((e) => e.kind === "error" && !e.fatal)
    .map((e) => (e as { message: string }).message);
const fatal = (events: HarnessEvent[]) =>
  events.find((e): e is Extract<HarnessEvent, { kind: "error" }> => e.kind === "error" && e.fatal);

describe("workspace trust", () => {
  it("runs pass --trust, never --force or --yolo", async () => {
    const { argv, events } = await run();
    expect(argv).toContain("--trust");
    expect(argv.join(" ")).not.toMatch(/--force|--yolo|(^| )-f( |$)/);
    expect(events.at(-1)).toEqual(expect.objectContaining({ kind: "result", ok: true }));
  });

  it("resumed runs and the test prompt pass --trust too", async () => {
    const args = buildCursorArgs({
      req: req({ conversationId: "chat-1" }),
      mode: "resume",
      features: { ...CURSOR_VERIFIED_FEATURES, resume: true },
    });
    expect(args).toContain("--trust");

    const bin = cli();
    const argvFile = join(temp(), "argv");
    await deepCheck({
      bin,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: temp(),
        ARGV_FILE: argvFile,
        REPLAY: fixture("reply.jsonl"),
      },
    });
    const argv = readFileSync(argvFile, "utf8").split("\n");
    expect(argv).toContain("--trust");
    expect(argv.join(" ")).not.toMatch(/--force|--yolo/);
  });
});

describe("the model a run gets", () => {
  it("nothing named: --model auto, so a stale account default cannot break the run", async () => {
    const { argv } = await run();
    expect(argv.slice(argv.indexOf("--model"), argv.indexOf("--model") + 2)).toEqual([
      "--model",
      "auto",
    ]);
  });

  it("a current model is passed as is", async () => {
    const { argv, events } = await run({ model: "claude-sonnet-5-5-medium" });
    expect(argv).toContain("claude-sonnet-5-5-medium");
    expect(notices(events)).toEqual([]);
  });

  it("a retired id (request or plugin setting) runs on auto, with a notice", async () => {
    const cases: { model: string | null; defaultModel?: string; stale: string }[] = [
      { model: "sonnet-4", stale: "sonnet-4" },
      { model: null, defaultModel: "gpt-5", stale: "gpt-5" },
      { model: "sonnet-4-thinking", stale: "sonnet-4-thinking" },
    ];
    for (const c of cases) {
      // The fake CLI cannot list: retired ids are refused without the live list.
      const r = req({ model: c.model });
      const file = join(temp(), "echo.json");
      Object.assign(r.env, { FAKE_CLI_SCENARIO: "echo", FAKE_CLI_ECHO_FILE: file });
      const h = createCursorHarness({
        bin: FAKE_CLI_PATH,
        auth: fixedAuth({ kind: "none" }),
        ...(c.defaultModel ? { defaultModel: c.defaultModel } : {}),
      });
      const { events } = await collectRun(await h.start(r));
      const argv = (JSON.parse(readFileSync(file, "utf8")) as { argv: string[] }).argv;
      expect(argv.slice(-2), c.stale).toEqual(["--model", "auto"]);
      expect(notices(events).join(" ")).toContain(`"${c.stale}"`);
    }
  });

  it("an id the live list lacks runs on auto, with a notice", async () => {
    const { argv, events } = await run({ model: "claude-sonnet-3-old" });
    expect(argv).toContain("auto");
    expect(argv).not.toContain("claude-sonnet-3-old");
    expect(notices(events).join(" ")).toContain('"claude-sonnet-3-old"');
  });

  it("without a live list, an unknown id is kept (nothing refused on a guess)", async () => {
    const r = req({ model: "some-new-model" });
    const file = join(temp(), "echo.json");
    Object.assign(r.env, { FAKE_CLI_SCENARIO: "echo", FAKE_CLI_ECHO_FILE: file });
    const h = createCursorHarness({ bin: FAKE_CLI_PATH, auth: fixedAuth({ kind: "none" }) });
    const { events } = await collectRun(await h.start(r));
    expect((JSON.parse(readFileSync(file, "utf8")) as { argv: string[] }).argv).toContain(
      "some-new-model",
    );
    expect(notices(events)).toEqual([]);
  });
});

describe("a run that ends without a result says why", () => {
  it("a plain error line on stdout", async () => {
    const { events } = await run({
      env: { REPLAY: "", STDOUT: "NonRetriableError: Provider Error (model unavailable)" },
    });
    const f = fatal(events);
    expect(f?.message).toMatch(/^cursor-agent exited without a result \(code 1/);
    expect(f?.message).toContain("NonRetriableError: Provider Error (model unavailable)");
  });

  it("the workspace-trust prompt on stderr", async () => {
    const { events } = await run({
      env: { REPLAY: "", STDERR: "Pass --trust, --yolo, or -f if you trust this directory" },
    });
    expect(fatal(events)?.message).toContain("if you trust this directory");
  });

  it("the run's key and token-shaped strings never reach the message", async () => {
    const { events } = await run({
      env: {
        REPLAY: "",
        STDOUT: `error: bad request for ${KEY}`,
        STDERR: `failed with token AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 and ${KEY}`,
      },
    });
    const msg = fatal(events)?.message ?? "";
    expect(msg).toContain("failed with token");
    expect(msg).not.toContain(KEY);
    expect(msg).not.toContain("AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
    expect(msg).toContain("[redacted]");
  });

  it("signed out is still recognised", async () => {
    const { events } = await run({
      env: { REPLAY: "", STDERR: "Error: Authentication required. Run 'cursor-agent login'" },
    });
    expect(notices(events)).toContain(NOT_SIGNED_IN);
    expect(fatal(events)?.message).toContain("Authentication required");
  });

  it("noResultDetail: nothing to say, the cap, ANSI and model ids kept", () => {
    expect(noResultDetail({ errorLines: [], stderrTail: "\n \n" })).toBeNull();
    const long = noResultDetail({ errorLines: [], stderrTail: "error ".repeat(200) });
    expect(long!.length).toBeLessThanOrEqual(300);
    expect(
      noResultDetail({
        errorLines: ["\u001b[31mNonRetriableError\u001b[0m: claude-opus-4-8-thinking-max-fast"],
        stderrTail: "",
      }),
    ).toBe("NonRetriableError: claude-opus-4-8-thinking-max-fast");
  });
});
