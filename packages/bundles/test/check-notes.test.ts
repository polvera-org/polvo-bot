// The "Update the docs" skill ships scripts/check-notes.mjs: plain Node, no dependencies. It checks
// a folder of markdown notes (the space's shared folder): links that point nowhere, files missing
// from INDEX.md, and "Last verified" dates that are stale or not real dates.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../content/skills/update-the-docs/scripts/check-notes.mjs", import.meta.url));
const TODAY = "2026-12-15";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "check-notes-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function write(rel: string, text: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
}

function run(...args: string[]): { code: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

interface Report {
  ok: boolean;
  checked: number;
  errors: string[];
  warnings: string[];
}

function report(...args: string[]): Report {
  const r = run(dir, "--json", "--today", TODAY, ...args);
  return JSON.parse(r.stdout) as Report;
}

describe("check-notes.mjs", () => {
  it("uses only Node's own modules", () => {
    const imports = [...readFileSync(SCRIPT, "utf8").matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]!);
    expect(imports.length).toBeGreaterThan(0);
    for (const m of imports) expect(m, m).toMatch(/^node:/);
  });

  it("passes a tidy folder, and says so in text and JSON", () => {
    write("INDEX.md", "# Shared\n\n- [Clients](clients.md): who they are\n- `pricing/plans.md`: the price list\n");
    write("clients.md", "# Clients\n\nLast verified: 2026-12-01\n\nSee [the plans](pricing/plans.md#monthly).\n");
    write("pricing/plans.md", "# Plans\n\n**Last verified:** 2026-11-20\n\nBack to [clients](../clients.md).\n");
    const text = run(dir, "--today", TODAY);
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(/^PASS: 3 files checked, 0 errors, 0 warnings/);
    expect(report()).toEqual({ ok: true, checked: 3, errors: [], warnings: [] });
  });

  it("fails on a link (inline or reference) that points nowhere, and ignores web links, anchors and code", () => {
    write(
      "a.md",
      [
        "Last verified: 2026-12-01",
        "[gone](missing.md) [web](https://example.com/x.md) [mail](mailto:x@example.com) [top](#a)",
        "`[inline](nowhere.md)`",
        "```",
        "[fenced](also-nowhere.md)",
        "```",
        "[spaced](<my note.md>) [encoded](my%20note.md \"title\")",
        "",
        "[ref]: gone-ref.md",
      ].join("\n"),
    );
    write("my note.md", "Last verified: 2026-12-01\n");
    write("INDEX.md", "- [A](a.md)\n- [My note](my%20note.md)\n");
    const r = report();
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual(["a.md: link to missing.md points nowhere", "a.md: link to gone-ref.md points nowhere"]);
    expect(run(dir, "--today", TODAY).code).toBe(1);
  });

  it("warns on a file INDEX.md does not list, by whole path, not by a substring", () => {
    write("INDEX.md", "- [Data](data.md)\n");
    write("data.md", "Last verified: 2026-12-01\n");
    write("a.md", "Last verified: 2026-12-01\n");
    write("notes/plan.txt", "plain text counts too\n");
    const r = report();
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual(["a.md: not listed in INDEX.md", "notes/plan.txt: not listed in INDEX.md"]);
  });

  it("accepts INDEX.md lines that name paths from one level up, starting with the folder's own name", () => {
    write("context/INDEX.md", "- `context/notes/a.md`: the a note\n- context/b.md (the b note)\n- `other/c.md`: not this folder\n");
    write("context/notes/a.md", "Last verified: 2026-12-01\n");
    write("context/b.md", "Last verified: 2026-12-01\n");
    write("context/c.md", "Last verified: 2026-12-01\n");
    const r = run(join(dir, "context"), "--json", "--today", TODAY);
    expect(r.code).toBe(0);
    expect((JSON.parse(r.stdout) as Report).warnings).toEqual(["c.md: not listed in INDEX.md"]);
  });

  it("errors when INDEX.md is missing, and warns when it is over the 200 lines an agent is shown", () => {
    write("a.md", "Last verified: 2026-12-01\n");
    expect(report().errors).toEqual(["INDEX.md is missing"]);
    write("INDEX.md", ["- [A](a.md)", ...Array.from({ length: 200 }, (_, i) => `line ${i}`)].join("\n") + "\n");
    expect(report().warnings).toEqual(["INDEX.md: 201 lines; only the first 200 are shown to agents"]);
  });

  it("warns on a stale or future date and errors on a date that does not exist; --max-age-days moves the line", () => {
    write("INDEX.md", "- [Old](old.md)\n- [Soon](soon.md)\n- [Bad](bad.md)\n- [None](none.md)\n");
    write("old.md", "---\nlast_verified: 2026-08-01\n---\n# Old\n");
    write("soon.md", "Last verified: 2027-01-02\n");
    write("bad.md", "Last verified: 2026-02-30\n");
    write("none.md", "# No date\n");
    const r = report();
    expect(r.errors).toEqual(["bad.md: Last verified 2026-02-30 is not a real date"]);
    expect(r.warnings).toEqual([
      "none.md: no Last verified date",
      "old.md: Last verified 2026-08-01 is 136 days old (limit 90)",
      "soon.md: Last verified 2027-01-02 is in the future",
    ]);
    expect(report("--max-age-days", "200").warnings).not.toContain(
      "old.md: Last verified 2026-08-01 is 136 days old (limit 90)",
    );
  });

  it("leaves archive/ and dot folders alone", () => {
    write("INDEX.md", "- [A](a.md)\n");
    write("a.md", "Last verified: 2026-12-01\n");
    write("archive/old.md", "Last verified: 2020-01-01\n[gone](nowhere.md)\n");
    write(".hidden/x.md", "[gone](nowhere.md)\n");
    expect(report()).toEqual({ ok: true, checked: 2, errors: [], warnings: [] });
  });

  it("does not follow a symlink, to a folder or a file, and warns that it was not checked", () => {
    write("INDEX.md", "- [A](a.md)\n- [B](b.md)\n");
    write("a.md", "Last verified: 2026-12-01\n");
    symlinkSync(dir, join(dir, "loop"));
    symlinkSync(join(dir, "a.md"), join(dir, "b.md"));
    const r = report();
    expect(r).toMatchObject({ ok: true, checked: 2, errors: [] });
    expect(r.warnings).toEqual([
      expect.stringMatching(/^b\.md: is a symlink; not followed or checked/),
      expect.stringMatching(/^loop: is a symlink; not followed or checked/),
    ]);
  });

  it("exits 2 with a usage line on a missing folder or a bad option", () => {
    const none = run();
    expect(none.code).toBe(2);
    expect(none.stderr).toMatch(/Usage: node scripts\/check-notes\.mjs <folder>/);
    const gone = run(join(dir, "nope"));
    expect(gone.code).toBe(2);
    expect(gone.stderr).toMatch(/not a folder/);
    expect(run(dir, "--max-age-days", "soon").code).toBe(2);
    expect(run(dir, "--today", "yesterday").code).toBe(2);
    expect(run(dir, "--bogus").code).toBe(2);
    const help = run("--help");
    expect(help.code).toBe(0);
    expect(help.stdout).toMatch(/Usage:/);
  });
});
