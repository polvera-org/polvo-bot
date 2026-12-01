// What a tool row keeps of a call's diff and output (tool-call-rows design 2.3): each cap, and the
// order that keeps a secret from being split by a cut: redacted whole first, then trimmed.
import { describe, expect, it } from "vitest";

import { REDACTED, createSecretRedactor, isSensitivePath } from "../../src/index.js";
import {
  MAX_DIFF_FILES,
  MAX_DIFF_PATH,
  MAX_DIFF_TOTAL,
  MAX_OUTPUT_RAW,
  MAX_OUTPUT_TAIL,
  boundDiff,
  boundOutput,
  commandNamesSensitive,
} from "../../src/events/tool-payload.js";

const lines = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`).join("\n");

const redactor = createSecretRedactor({ secrets: ["correct-horse-battery-staple-4417"] });
const redact = (s: string) => redactor.redact(s);

/** A made-up private key of 20 lines: its armour, and filler lines that are no key at all. */
const pemLines = () => [
  "-----BEGIN PRIVATE KEY-----",
  ...Array.from({ length: 18 }, (_, i) => `FILLER${String(i + 2).padStart(2, "0")}${"q".repeat(56)}`),
  "-----END PRIVATE KEY-----",
];

describe("boundDiff", () => {
  it("keeps a new file's text as it is, with no start line", () => {
    expect(boundDiff([{ path: "a.ts", newText: "export {};\n" }], isSensitivePath, redact)).toEqual({
      diff: [{ path: "a.ts", newText: "export {};\n" }],
      // Its path counts too.
      kept: 15,
      sizes: new Map([["a.ts", 15]]),
    });
  });

  it("a sensitive path keeps its path only; a NUL in either text is binary", () => {
    const { diff } = boundDiff(
      [
        { path: "/work/repo/.env", oldText: "A=1", newText: "A=2" },
        { path: "logo.png", newText: "PNG\u0000\u0001" },
        { path: "b.bin", oldText: "x\u0000", newText: "y" },
      ],
      isSensitivePath,
      redact,
    );
    expect(diff).toEqual([
      { path: "/work/repo/.env", omitted: "sensitive" },
      { path: "logo.png", omitted: "binary" },
      { path: "b.bin", omitted: "binary" },
    ]);
  });

  it("trims an edit to the changed lines plus 3 lines of context, and says where it starts", () => {
    const old = lines(1, 40);
    const next = old.replace("line 20\nline 21", "line twenty\nline 21 changed");
    const { diff } = boundDiff([{ path: "a.ts", oldText: old, newText: next }], isSensitivePath, redact);
    expect(diff).toEqual([
      {
        path: "a.ts",
        oldText: lines(17, 24),
        newText: [lines(17, 19), "line twenty", "line 21 changed", lines(22, 24)].join("\n"),
        startLine: 17,
      },
    ]);
  });

  it("a change at the top keeps the lines it has; equal texts keep their last lines", () => {
    const old = lines(1, 10);
    expect(boundDiff([{ path: "a", oldText: old, newText: `new\n${old}` }], isSensitivePath, redact).diff).toEqual([
      { path: "a", oldText: lines(1, 3), newText: `new\n${lines(1, 3)}`, startLine: 1 },
    ]);
    expect(boundDiff([{ path: "a", oldText: old, newText: old }], isSensitivePath, redact).diff).toEqual([
      { path: "a", oldText: lines(8, 10), newText: lines(8, 10), startLine: 8 },
    ]);
  });

  it("startLine counts within the oldText the harness sent, not the file it came from", () => {
    // An Edit's old_string is a fragment: its first line may be the file's line 120, and is still 1.
    const { diff } = boundDiff(
      [{ path: "a.ts", oldText: "a\nb\nc\nd\ne", newText: "a\nb\nc\nd\nE" }],
      isSensitivePath,
      redact,
    );
    expect(diff).toEqual([{ path: "a.ts", oldText: "b\nc\nd\ne", newText: "b\nc\nd\nE", startLine: 2 }]);
  });

  it("a side over 24 000 characters after trimming is too large", () => {
    const big = "x".repeat(24_001);
    expect(boundDiff([{ path: "a", newText: big }], isSensitivePath, redact).diff).toEqual([
      { path: "a", omitted: "too_large" },
    ]);
    expect(boundDiff([{ path: "a", oldText: "a", newText: big }], isSensitivePath, redact).diff).toEqual([
      { path: "a", omitted: "too_large" },
    ]);
    // A long file with a one-line change trims well under the cap and is kept.
    const long = Array.from({ length: 5000 }, (_, i) => `row ${i} ${"y".repeat(20)}`).join("\n");
    const kept = boundDiff(
      [{ path: "a", oldText: long, newText: long.replace("row 2500 ", "row two ") }],
      isSensitivePath,
      redact,
    ).diff[0]!;
    expect(kept).toMatchObject({ path: "a", startLine: 2498 });
  });

  it("once a call has kept 64 000 characters, the next files are too large", () => {
    const side = "z".repeat(20_000);
    const raw = [1, 2, 3, 4].map((n) => ({ path: `f${n}`, newText: side }));
    const first = boundDiff(raw, isSensitivePath, redact);
    expect(first.diff.map((d) => ("omitted" in d ? d.omitted : "kept"))).toEqual([
      "kept",
      "kept",
      "kept",
      "too_large",
    ]);
    // Three texts and four paths: a path is kept, so counted, even beside a text that is not.
    expect(first.kept).toBe(60_008);
    // The total carries over to the call's next update.
    expect(boundDiff([{ path: "g", newText: "w".repeat(3_992) }], isSensitivePath, redact, first.sizes).diff).toEqual([
      { path: "g", omitted: "too_large" },
    ]);
    expect(boundDiff([{ path: "g", newText: "w".repeat(3_991) }], isSensitivePath, redact, first.sizes).kept).toBe(
      MAX_DIFF_TOTAL,
    );
  });

  it("a file sent again replaces its earlier charge; the same path twice in one diff counts twice", () => {
    const side = "z".repeat(20_000);
    const first = boundDiff(
      [{ path: "a", newText: side }, { path: "b", newText: side }],
      isSensitivePath,
      redact,
    );
    expect(first.kept).toBe(40_002);
    // An update sends both again, one of them changed: each replaces its own charge.
    const again = boundDiff(
      [{ path: "a", newText: "y".repeat(20_000) }, { path: "b", newText: side }],
      isSensitivePath,
      redact,
      first.sizes,
    );
    expect(again.diff.every((d) => !("omitted" in d))).toBe(true);
    expect(again.kept).toBe(40_002);
    // One file that shrank frees room for another.
    const shrunk = boundDiff([{ path: "a", newText: "y" }], isSensitivePath, redact, again.sizes);
    expect(shrunk.kept).toBe(20_003);
    expect(boundDiff([{ path: "c", newText: "x".repeat(23_000) }], isSensitivePath, redact, shrunk.sizes).diff).toEqual([
      { path: "c", newText: "x".repeat(23_000) },
    ]);
    // Within one diff a repeated path is not a re-send: both texts are kept, so both count.
    const twice = boundDiff(
      [1, 2, 3, 4].map(() => ({ path: "a", newText: side })),
      isSensitivePath,
      redact,
    );
    expect(twice.diff.map((d) => ("omitted" in d ? d.omitted : "kept"))).toEqual(["kept", "kept", "kept", "too_large"]);
    expect(twice.kept).toBe(60_004);
  });

  it("clips a path to 1 KB and counts every path against the total, an omitted file's too", () => {
    const long = (n: number) => `${"p".repeat(100_000)}${n}`;
    const raw = Array.from({ length: MAX_DIFF_FILES }, (_, i) => ({ path: long(i), omitted: "binary" as const }));
    const omitted = boundDiff(raw, isSensitivePath, redact);
    for (const d of omitted.diff) expect(d.path.length).toBeLessThanOrEqual(MAX_DIFF_PATH);
    expect(omitted.kept).toBe(MAX_DIFF_FILES * MAX_DIFF_PATH);
    expect(JSON.stringify(omitted.diff).length).toBeLessThan(MAX_DIFF_FILES * (MAX_DIFF_PATH + 100));
    // A kept file: its clipped path and its text, against the same total.
    const kept = boundDiff([{ path: long(0), newText: "x" }], isSensitivePath, redact);
    expect(kept.diff[0]!.path.length).toBe(MAX_DIFF_PATH);
    expect(kept.kept).toBe(MAX_DIFF_PATH + 1);
    // A sensitive one keeps its path, clipped.
    const [secret] = boundDiff([{ path: `${"d/".repeat(60_000)}.env`, newText: "A=1" }], isSensitivePath, redact).diff;
    expect(secret).toMatchObject({ omitted: "sensitive" });
    expect(secret!.path).toBe(`${"d/".repeat(511)}d…`);
  });

  it("redacts each side whole before trimming, so a key's body never loses its armour", () => {
    const old = pemLines();
    const next = [...old];
    next[9] = `CHANGED${"r".repeat(57)}`;
    // Trimmed first, the edit would keep lines 7 to 13: key lines with no BEGIN line before them.
    const { diff } = boundDiff(
      [{ path: "test/fixtures.ts", oldText: old.join("\n"), newText: next.join("\n") }],
      isSensitivePath,
      redact,
    );
    const kept = JSON.stringify(diff);
    for (const line of [...old.slice(1, -1), next[9]]) expect(kept).not.toContain(line);
    expect(kept).toContain(REDACTED);
    // A new file's text is redacted too.
    expect(boundDiff([{ path: "k.pem.txt", newText: old.join("\n") }], isSensitivePath, redact).diff).toEqual([
      { path: "k.pem.txt", newText: REDACTED },
    ]);
  });

  it("keeps the first 50 files and drops the rest", () => {
    const raw = Array.from({ length: 60 }, (_, i) => ({ path: `f${i}.ts`, newText: "x" }));
    const { diff } = boundDiff(raw, isSensitivePath, redact);
    expect(diff).toHaveLength(MAX_DIFF_FILES);
    expect(diff.at(-1)).toEqual({ path: "f49.ts", newText: "x" });
  });
});

describe("commandNamesSensitive", () => {
  const names = (command: unknown) => commandNamesSensitive({ command }, isSensitivePath);

  it("is true when a word of the command is a sensitive path, between any shell operators", () => {
    for (const command of [
      "cat .env",
      "cat ~/.aws/credentials",
      "head -5 /w/.netrc && echo ok",
      "cat .pgpass|grep db",
      "echo $(cat secrets/service-account.json)",
      "echo `cat .git-credentials`",
      "grep x <~/.npmrc",
      "cat \".env.local\"",
      "cat '/home/u/.ssh/id_ed25519'",
      "docker run --env-file=.env app",
    ])
      expect(names(command), command).toBe(true);
  });

  it("reads an argv the same way", () => {
    expect(names(["sh", "-c", "cat ~/.aws/credentials"])).toBe(true);
    expect(names(["ls", "-la"])).toBe(false);
  });

  it("is false for a command that names no sensitive file, and for an input with no command", () => {
    for (const command of ["ls src", "cat README.md", "npm test", "cat src/credentials.ts", ""])
      expect(names(command), command).toBe(false);
    expect(commandNamesSensitive({ file_path: ".env" }, isSensitivePath)).toBe(false);
    expect(commandNamesSensitive(undefined, isSensitivePath)).toBe(false);
    expect(names(42)).toBe(false);
  });
});

describe("boundOutput", () => {
  it("short output is kept whole, redacted, with its exit code", () => {
    expect(boundOutput("ok\ncorrect-horse-battery-staple-4417\n", redact, 2)).toEqual({
      text: `ok\n${REDACTED}\n`,
      truncated: false,
      exitCode: 2,
    });
    expect(boundOutput("", redact)).toEqual({ text: "", truncated: false });
    // A non-integer exit code is not one.
    expect(boundOutput("x", redact, 1.5)).toEqual({ text: "x", truncated: false });
  });

  it("keeps the last 4096 characters, cut forward to the next line when one starts near the cut", () => {
    const out = Array.from({ length: 1000 }, (_, i) => `out ${String(i).padStart(5, "0")}`).join("\n");
    const bounded = boundOutput(out, redact);
    expect(bounded.truncated).toBe(true);
    expect(bounded.text.length).toBeLessThanOrEqual(MAX_OUTPUT_TAIL);
    expect(bounded.text.length).toBeGreaterThanOrEqual(MAX_OUTPUT_TAIL - 10);
    expect(bounded.text.startsWith("out ")).toBe(true);
    expect(bounded.text.endsWith("out 00999")).toBe(true);
    // No newline in the first 200 characters of the tail: the cut stays where it is.
    const flat = "a".repeat(10_000);
    expect(boundOutput(flat, redact)).toEqual({ text: "a".repeat(MAX_OUTPUT_TAIL), truncated: true });
  });

  it("redacts before the tail cut, so a secret across the cut is never half kept", () => {
    const secret = "correct-horse-battery-staple-4417";
    const half = Math.floor(secret.length / 2);
    // Cut first, the tail would start in the middle of the secret: its second half would stay.
    const raw = "a".repeat(5_000) + secret + "b".repeat(MAX_OUTPUT_TAIL - (secret.length - half));
    expect(raw.slice(-MAX_OUTPUT_TAIL).startsWith(secret.slice(half))).toBe(true);
    const { text, truncated } = boundOutput(raw, redact);
    expect(truncated).toBe(true);
    expect(text).not.toContain(secret.slice(half));
    expect(text).toContain(REDACTED);
  });

  it("output over 64 KB is read from its last 64 KB only, from the first line that starts in it", () => {
    // The 64 KB window starts inside the long line: that part line is dropped, not kept half.
    const raw = `${"x".repeat(70_000)}\nend`;
    expect(boundOutput(raw, redact)).toEqual({ text: "end", truncated: true });
    // CRLF: the window still starts after a line break.
    expect(boundOutput(`${"x".repeat(70_000)}\r\nend\r\n`, redact)).toEqual({ text: "end\r\n", truncated: true });
    // One line longer than the window, with no break in it: kept from where the window starts.
    expect(boundOutput("y".repeat(70_000), redact)).toEqual({ text: "y".repeat(MAX_OUTPUT_TAIL), truncated: true });
  });

  it("one long line with a final newline is kept from where the window starts, not dropped", () => {
    // `curl … | jq -c` or `cat app.min.js`: the window's only line break is the last character.
    const raw = `{"a":"v${"x".repeat(70_000)}"}\n`;
    expect(boundOutput(raw, redact)).toEqual({ text: raw.slice(-MAX_OUTPUT_TAIL), truncated: true });
    // Only whitespace after the break: the cut line is still kept.
    const spaced = `${"z".repeat(70_000)}\n  \r\n`;
    expect(boundOutput(spaced, redact)).toEqual({ text: spaced.slice(-MAX_OUTPUT_TAIL), truncated: true });
  });

  /** `count` made-up private keys of 48 lines: armour around filler lines that are no key at all. */
  const keyFile = (count: number, eol: string) =>
    Array.from({ length: count }, (_, k) =>
      [
        "-----BEGIN PRIVATE KEY-----",
        ...Array.from({ length: 46 }, (_, l) => `K${k}L${l}`.padEnd(64, "q")),
        "-----END PRIVATE KEY-----",
      ].join(eol),
    ).join(eol);

  for (const [name, eol] of [
    ["LF", "\n"],
    ["CRLF", "\r\n"],
  ] as const) {
    it(`a key cut by the 64 KB window is dropped up to its END line, never kept without its armour (${name})`, () => {
      // `cat keys/*`: 23 keys, about 70 KB. Every whole key redacts to a marker, so the window
      // shrinks under 4 KB and nothing after it would cut the split key's body away.
      const raw = keyFile(23, eol);
      expect(raw.length).toBeGreaterThan(MAX_OUTPUT_RAW);
      const window = raw.slice(-MAX_OUTPUT_RAW);
      expect(window.indexOf("-----END")).toBeLessThan(window.indexOf("-----BEGIN"));
      const { text, truncated } = boundOutput(raw, redact);
      expect(truncated).toBe(true);
      expect(text).not.toMatch(/K\d+L\d+/);
      expect(text).not.toContain("-----END");
      expect(text.startsWith(REDACTED)).toBe(true);
    });
  }

  it("a PGP private key cut by the 64 KB window is dropped up to its END line", () => {
    // 23 made-up PGP key blocks: armour around filler lines that are no key at all.
    const raw = Array.from({ length: 23 }, (_, k) =>
      [
        "-----BEGIN PGP PRIVATE KEY BLOCK-----",
        "",
        ...Array.from({ length: 46 }, (_, l) => `P${k}L${l}`.padEnd(64, "q")),
        "-----END PGP PRIVATE KEY BLOCK-----",
      ].join("\n"),
    ).join("\n");
    expect(raw.length).toBeGreaterThan(MAX_OUTPUT_RAW);
    const window = raw.slice(-MAX_OUTPUT_RAW);
    expect(window.indexOf("-----END")).toBeLessThan(window.indexOf("-----BEGIN"));
    const { text, truncated } = boundOutput(raw, redact);
    expect(truncated).toBe(true);
    expect(text).not.toMatch(/P\d+L\d+/);
    expect(text).not.toContain("-----END");
    expect(text.startsWith(REDACTED)).toBe(true);
  });

  it("an END line with no BEGIN is left alone when nothing was cut", () => {
    const raw = "some text\n-----END PRIVATE KEY-----\nok";
    expect(boundOutput(raw, redact)).toEqual({ text: raw, truncated: false });
  });
});
