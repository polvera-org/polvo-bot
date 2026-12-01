// The RunLog's rules for tool rows (tool-call-rows design 2.3): a tool.updated only for an open
// call and at most 20 per call, diffs and input bounded on start and update, and a redacted output
// tail kept only for a terminal call. No database: the store is an array.
import { describe, expect, it } from "vitest";
import type { RunEventBody } from "@polvo/kernel";

import { REDACTED, RunLog, createSecretRedactor } from "../../src/index.js";
import type { StoredEvent } from "../../src/index.js";

const SECRET = "correct-horse-battery-staple-4417";

function testLog() {
  const stored: StoredEvent[] = [];
  const log = new RunLog({
    runId: "r1",
    redactor: createSecretRedactor({ secrets: [SECRET] }),
    coalesceMs: 0,
    store: (rows) => {
      stored.push(...rows);
      return Promise.resolve();
    },
    publish: () => undefined,
  });
  const append = async (...bodies: RunEventBody[]) => {
    for (const b of bodies) log.append(b);
    await log.flush();
  };
  const of = (type: string) => stored.filter((e) => e.type === type).map((e) => e.data);
  return { log, stored, append, of };
}

const started = (id: string, over: Partial<Extract<RunEventBody, { type: "tool.started" }>> = {}): RunEventBody => ({
  type: "tool.started",
  toolCallId: id,
  name: "Bash",
  origin: "harness",
  summary: "Bash",
  ...over,
});
const finished = (id: string, over: Partial<Extract<RunEventBody, { type: "tool.finished" }>> = {}): RunEventBody => ({
  type: "tool.finished",
  toolCallId: id,
  name: "Bash",
  ok: true,
  ...over,
});

describe("RunLog: tool.updated", () => {
  it("is kept for an open call only: never before its start, never after its finish", async () => {
    const t = testLog();
    await t.append(
      { type: "tool.updated", toolCallId: "t1", input: { command: "early" } },
      started("t1", { input: {} }),
      { type: "tool.updated", toolCallId: "t1", summary: "sleep 900", kind: "terminal", input: { command: "sleep 900" } },
      finished("t1"),
      { type: "tool.updated", toolCallId: "t1", input: { command: "late" } },
    );
    expect(t.stored.map((e) => e.type)).toEqual(["tool.started", "tool.updated", "tool.finished"]);
    expect(t.of("tool.updated")[0]).toMatchObject({
      toolCallId: "t1",
      summary: "sleep 900",
      kind: "terminal",
      input: { command: "sleep 900" },
    });
  });

  it("keeps 20 updates per call and drops the rest", async () => {
    const t = testLog();
    await t.append(started("t1"), started("t2"));
    for (let i = 0; i < 25; i++) {
      t.log.append({ type: "tool.updated", toolCallId: "t1", summary: `s${i}` });
      if (i < 3) t.log.append({ type: "tool.updated", toolCallId: "t2", summary: `s${i}` });
    }
    await t.log.flush();
    const updates = t.of("tool.updated");
    expect(updates.filter((u) => u.toolCallId === "t1")).toHaveLength(20);
    expect(updates.filter((u) => u.toolCallId === "t2")).toHaveLength(3);
    expect(updates.filter((u) => u.toolCallId === "t1").at(-1)).toMatchObject({ summary: "s19" });
  });

  it("bounds its input like a start's, and redacts it", async () => {
    const t = testLog();
    await t.append(
      started("t1"),
      { type: "tool.updated", toolCallId: "t1", input: { command: "x".repeat(20_000) } },
      { type: "tool.updated", toolCallId: "t1", input: { command: `echo ${SECRET}` } },
    );
    const [big, secret] = t.of("tool.updated");
    expect(big!.input).toEqual({ note: expect.stringMatching(/is not shown/) });
    expect(secret!.input).toEqual({ command: `echo ${REDACTED}` });
  });
});

describe("RunLog: a call's summary", () => {
  it("is clipped to 200 characters on start and on update, after it is redacted", async () => {
    const t = testLog();
    const huge = "s".repeat(200_000);
    await t.append(
      started("t1", { summary: huge }),
      ...Array.from({ length: 20 }, () => ({ type: "tool.updated" as const, toolCallId: "t1", summary: huge })),
      // Cut first, the secret's first half would be kept and no longer match.
      started("t2", { summary: `${"a".repeat(185)}${SECRET}` }),
      { type: "tool.updated", toolCallId: "t2", summary: "Running tests" },
    );
    const summaries = [...t.of("tool.started"), ...t.of("tool.updated")].map((e) => e.summary as string);
    expect(summaries).toHaveLength(23);
    for (const s of summaries) expect(s.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(t.stored).length).toBeLessThan(20_000);
    expect(JSON.stringify(t.stored)).not.toContain(SECRET.slice(0, 10));
    expect(t.of("tool.updated").at(-1)!.summary).toBe("Running tests");
  });

  it("is clipped on finish as well, after it is redacted: producers send it whole", async () => {
    const t = testLog();
    await t.append(
      started("t1"),
      finished("t1", { summary: "s".repeat(200_000) }),
      started("t2"),
      finished("t2", { summary: `${"a".repeat(185)}${SECRET}` }),
    );
    const summaries = t.of("tool.finished").map((e) => e.summary as string);
    expect(summaries).toHaveLength(2);
    for (const s of summaries) expect(s.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(t.stored)).not.toContain(SECRET.slice(0, 10));
  });
});

describe("RunLog: diffs and sensitive edits", () => {
  it("bounds a diff on start and on update, the 64 000 character total across both", async () => {
    const t = testLog();
    const side = "z".repeat(20_000);
    await t.append(
      started("t1", {
        name: "Edit",
        kind: "edit",
        diff: [
          { path: "a.ts", newText: side },
          { path: "b.ts", newText: side },
          { path: "logo.png", newText: "PNG\u0000" },
        ],
      }),
      { type: "tool.updated", toolCallId: "t1", diff: [{ path: "c.ts", newText: side }, { path: "d.ts", newText: side }] },
    );
    expect(t.of("tool.started")[0]!.diff).toEqual([
      { path: "a.ts", newText: side },
      { path: "b.ts", newText: side },
      { path: "logo.png", omitted: "binary" },
    ]);
    expect(t.of("tool.updated")[0]!.diff).toEqual([
      { path: "c.ts", newText: side },
      { path: "d.ts", omitted: "too_large" },
    ]);
  });

  it("a file sent again replaces its earlier charge against the total", async () => {
    // ACP sends every file of the call on each update, the latest text per path.
    const t = testLog();
    const side = (c: string) => c.repeat(20_000);
    await t.append(
      started("t1", { name: "Edit", kind: "edit", diff: [{ path: "a.ts", newText: side("a") }, { path: "b.ts", newText: side("b") }] }),
      { type: "tool.updated", toolCallId: "t1", diff: [{ path: "a.ts", newText: side("A") }, { path: "b.ts", newText: side("b") }] },
      { type: "tool.updated", toolCallId: "t1", diff: [{ path: "a.ts", newText: side("x") }, { path: "b.ts", newText: side("b") }] },
    );
    for (const update of t.of("tool.updated"))
      for (const d of update.diff as { path: string; omitted?: string }[]) expect(d).not.toHaveProperty("omitted");
    // A third file still counts beside the two kept: 40 008 + 20 004 fits, a fourth does not.
    await t.append({
      type: "tool.updated",
      toolCallId: "t1",
      diff: [
        { path: "a.ts", newText: side("a") },
        { path: "b.ts", newText: side("b") },
        { path: "c.ts", newText: side("c") },
        { path: "d.ts", newText: side("d") },
      ],
    });
    expect((t.of("tool.updated").at(-1)!.diff as { omitted?: string }[]).map((d) => d.omitted ?? "kept")).toEqual([
      "kept",
      "kept",
      "kept",
      "too_large",
    ]);
  });

  it("an edit of a sensitive file keeps its path only, in the diff and in the input", async () => {
    const t = testLog();
    await t.append(
      started("t1", {
        name: "Write",
        kind: "edit",
        input: { file_path: "/work/repo/.env", content: "TOKEN=abc123" },
        diff: [{ path: "/work/repo/.env", newText: "TOKEN=abc123" }],
      }),
      started("t2", { name: "Edit", kind: "edit", input: { path: "secrets/prod.key", old: "a", new: "b" } }),
      { type: "tool.updated", toolCallId: "t2", input: { path: "secrets/prod.key", new: "c" } },
      started("t3", { name: "Edit", kind: "edit", input: { file_path: "src/a.ts", new_string: "x" } }),
      // The file named once, by the diff: a later input without its path is cut too.
      started("t4", { name: "Write", kind: "edit", diff: [{ path: ".env.local", newText: "TOKEN=abc123" }] }),
      { type: "tool.updated", toolCallId: "t4", input: { content: "TOKEN=abc123" } },
    );
    const [envWrite, keyEdit, plain] = t.of("tool.started");
    expect(envWrite).toMatchObject({
      input: { file_path: "/work/repo/.env" },
      diff: [{ path: "/work/repo/.env", omitted: "sensitive" }],
    });
    expect(keyEdit!.input).toEqual({ path: "secrets/prod.key" });
    expect(t.of("tool.updated").map((u) => u.input)).toEqual([{ path: "secrets/prod.key" }, {}]);
    expect(plain!.input).toEqual({ file_path: "src/a.ts", new_string: "x" });
    expect(JSON.stringify(t.stored)).not.toContain("abc123");
  });

  it("knows a file by notebook_path and filePath too", async () => {
    const t = testLog();
    await t.append(
      started("t1", { name: "NotebookEdit", kind: "edit", input: { notebook_path: "/w/.aws/keys.ipynb", new_source: "TOKEN=abc123" } }),
      started("t2", { name: "write", kind: "edit", input: { filePath: "/w/.env", content: "TOKEN=abc123" } }),
    );
    expect(t.of("tool.started").map((e) => e.input)).toEqual([
      { notebook_path: "/w/.aws/keys.ipynb" },
      { filePath: "/w/.env" },
    ]);
    expect(JSON.stringify(t.stored)).not.toContain("abc123");
  });

  it("redacts a diff's sides whole before trimming them to the change", async () => {
    const t = testLog();
    const key = [
      "-----BEGIN PRIVATE KEY-----",
      ...Array.from({ length: 18 }, (_, i) => `FILLER${String(i + 2).padStart(2, "0")}${"q".repeat(56)}`),
      "-----END PRIVATE KEY-----",
    ];
    const changed = [...key];
    changed[9] = `CHANGED${"r".repeat(57)}`;
    await t.append(
      started("t1", {
        name: "Edit",
        kind: "edit",
        diff: [{ path: "test/fixtures.ts", oldText: key.join("\n"), newText: changed.join("\n") }],
      }),
    );
    const stored = JSON.stringify(t.stored);
    for (const line of [...key.slice(1, -1), changed[9]]) expect(stored).not.toContain(line);
  });
});

describe("RunLog: output on tool.finished", () => {
  const output = (text: string, exitCode?: number) => ({
    text,
    truncated: false,
    ...(exitCode !== undefined ? { exitCode } : {}),
  });

  it("is kept for a terminal call, as a redacted tail with its exit code", async () => {
    const t = testLog();
    const long = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n");
    await t.append(
      started("t1", { kind: "terminal" }),
      finished("t1", { output: output(`token ${SECRET}\ndone`, 3) }),
      started("t2", { kind: "terminal" }),
      finished("t2", { output: output(long) }),
    );
    const [one, two] = t.of("tool.finished");
    expect(one!.output).toEqual({ text: `token ${REDACTED}\ndone`, truncated: false, exitCode: 3 });
    expect(two!.output).toMatchObject({ truncated: true });
    expect((two!.output as { text: string }).text.length).toBeLessThanOrEqual(4096);
    expect((two!.output as { text: string }).text.endsWith("line 1999")).toBe(true);
  });

  it("a kind learned by an update counts; any other kind, or none, keeps no output", async () => {
    const t = testLog();
    await t.append(
      started("t1"),
      { type: "tool.updated", toolCallId: "t1", kind: "terminal" },
      finished("t1", { output: output("ran") }),
      started("t2", { name: "Read", kind: "read" }),
      finished("t2", { name: "Read", output: output("file contents") }),
      started("t3"),
      finished("t3", { output: output("no kind") }),
      started("t4", { kind: "terminal" }),
      { type: "tool.updated", toolCallId: "t4", kind: "other" },
      finished("t4", { output: output("now other") }),
    );
    expect(t.of("tool.finished").map((f) => f.output ?? null)).toEqual([
      { text: "ran", truncated: false },
      null,
      null,
      null,
    ]);
  });

  it("a call that named a sensitive file keeps no output, whatever kind it becomes", async () => {
    const t = testLog();
    await t.append(
      started("t1", { name: "Read", kind: "read", input: { file_path: "/work/repo/.env" } }),
      { type: "tool.updated", toolCallId: "t1", kind: "terminal" },
      finished("t1", { name: "Read", output: output("TOKEN=abc123") }),
    );
    expect(t.of("tool.finished")[0]!.output).toBeUndefined();
    expect(JSON.stringify(t.stored)).not.toContain("abc123");
  });

  it("a terminal call whose command names a sensitive file keeps no output, but keeps its command", async () => {
    const t = testLog();
    const commands = ["cat .env", "cat ~/.aws/credentials", "head -5 /w/.netrc && echo ok", "ls src", "cat README.md"];
    for (const [i, command] of commands.entries()) {
      t.log.append(started(`t${i}`, { kind: "terminal", input: { command } }));
      t.log.append(finished(`t${i}`, { output: output(`contents ${i}`) }));
    }
    await t.log.flush();
    expect(t.of("tool.started").map((s) => s.input)).toEqual(commands.map((command) => ({ command })));
    expect(t.of("tool.finished").map((f) => (f.output as { text: string } | undefined)?.text ?? null)).toEqual([
      null,
      null,
      null,
      "contents 3",
      "contents 4",
    ]);
  });

  it("a command that names a sensitive file in a later update keeps no output either", async () => {
    // ACP starts an execute call with empty input and sends its command in an update.
    const t = testLog();
    await t.append(
      started("t1", { kind: "terminal", input: {} }),
      { type: "tool.updated", toolCallId: "t1", input: { command: ["sh", "-c", "cat .pgpass"] } },
      { type: "tool.updated", toolCallId: "t1", input: { command: "true" } },
      finished("t1", { output: output("db:5432:app:me:abc123") }),
    );
    expect(t.of("tool.updated")[0]!.input).toEqual({ command: ["sh", "-c", "cat .pgpass"] });
    expect(t.of("tool.finished")[0]!.output).toBeUndefined();
    expect(JSON.stringify(t.stored)).not.toContain("abc123");
  });

  it("a call adopted after a restart has no kind, so its finish keeps no output", async () => {
    const t = testLog();
    t.log.adoptOpenTools([["t1", "Bash"]]);
    expect([...t.log.danglingTools]).toEqual([["t1", "Bash"]]);
    await t.append(finished("t1", { output: output("after restart") }));
    expect(t.of("tool.finished")).toHaveLength(1);
    expect(t.of("tool.finished")[0]!.output).toBeUndefined();
  });
});
