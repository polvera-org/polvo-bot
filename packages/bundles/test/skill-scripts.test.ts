// The scripts bundled skills ship: plain Node, no dependencies, run the way SKILL.md says
// (`node scripts/<name>.mjs ...`). Each is run here as a child process, exactly as an agent would.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import { catalog } from "../src/index.js";

const skillsRoot = fileURLToPath(new URL("../content/skills/", import.meta.url));

function run(skill: string, script: string, args: string[]) {
  const r = spawnSync(process.execPath, [join(skillsRoot, skill, "scripts", script), ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) as Record<string, unknown> };
}

describe("every bundled script", () => {
  it("is plain Node with no dependency: only node: built-ins are imported", () => {
    const scripts = catalog.bundle.skills.flatMap((s) => (s.files ?? []).filter((f) => f.path.startsWith("scripts/")));
    expect(scripts.length).toBeGreaterThan(0);
    for (const f of scripts) {
      expect(f.path, f.path).toMatch(/\.mjs$/);
      for (const m of f.content.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)) expect(m[1], f.path).toMatch(/^node:/);
      expect(f.content, f.path).not.toMatch(/\brequire\(/);
    }
  });
});

describe("financial-analysis: scripts/calc.mjs", () => {
  const calc = (...args: string[]) => run("financial-analysis", "calc.mjs", args);

  it("prints usage on --help and with no command", () => {
    for (const args of [["--help"], []]) {
      const r = calc(...args);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/node scripts\/calc\.mjs runway/);
    }
  });

  it("runway: months of cash at the net burn, and none when revenue covers spend", () => {
    const r = calc("runway", "--cash", "50000", "--burn", "4500", "--revenue", "1200", "--currency", "USD");
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ currency: "USD", period: "mo", net_burn: 3300, runway_months: 15.15, status: "burning" });
    expect(calc("runway", "--cash", "100", "--burn", "50", "--revenue", "80", "--currency", "USD").json()).toMatchObject({
      net_burn: -30, runway_months: null, status: "cash_flow_positive",
    });
  });

  it("warns when no currency is given, and still computes", () => {
    const out = calc("runway", "--cash", "1000", "--burn", "100").json();
    expect(out.runway_months).toBe(10);
    expect(out.warnings).toEqual([expect.stringMatching(/--currency/)]);
  });

  it("runway: counts months only, and refuses another --period instead of mislabelling them", () => {
    expect(calc("runway", "--cash", "1000", "--burn", "100", "--period", "mo").json()).toMatchObject({ period: "mo", runway_months: 10 });
    const yearly = calc("runway", "--cash", "1000", "--burn", "100", "--period", "yr");
    expect(yearly.code).toBe(1);
    expect(yearly.out).toBe("");
    expect((JSON.parse(yearly.err) as { error: string }).error).toMatch(/runway.*--period mo/);
  });

  it("unit-econ: margin, lifetime value, payback and LTV to CAC", () => {
    expect(calc("unit-econ", "--price", "29", "--cogs", "6.5", "--cac", "90", "--monthly-churn", "0.04", "--currency", "USD").json()).toMatchObject({
      gross_profit_per_month: 22.5, gross_margin_pct: 77.59, avg_lifetime_months: 25, ltv: 562.5, ltv_to_cac: 6.25, cac_payback_months: 4,
    });
  });

  it("unit-econ: no lifetime value, ratio or payback when there is no gross profit, and the output says why", () => {
    for (const [p, c] of [["5", "8"], ["8", "8"]] as const) {
      const out = calc("unit-econ", "--price", p, "--cogs", c, "--cac", "90", "--monthly-churn", "0.04").json();
      expect(out, `${p}/${c}`).toMatchObject({ ltv: null, ltv_to_cac: null, cac_payback_months: null });
      expect(out.ltv_note, `${p}/${c}`).toMatch(/no gross profit/);
    }
    expect(calc("unit-econ", "--price", "29", "--cogs", "6.5", "--monthly-churn", "0.04").json()).not.toHaveProperty("ltv_note");
  });

  it("unit-econ: works per month from a monthly churn, and refuses another --period", () => {
    const yearly = calc("unit-econ", "--price", "29", "--cogs", "6.5", "--monthly-churn", "0.04", "--period", "yr");
    expect(yearly.code).toBe(1);
    expect(yearly.out).toBe("");
    expect((JSON.parse(yearly.err) as { error: string }).error).toMatch(/unit-econ.*--period mo/);
  });

  it("price: the price that keeps a target gross margin", () => {
    expect(calc("price", "--cogs", "6", "--margin", "0.75", "--currency", "USD").json()).toMatchObject({ price: 24, gross_profit: 18 });
    expect(calc("price", "--cogs", "6", "--margin", "1").code).toBe(1);
  });

  it("token-cost: input, cached input and output per user, and the total", () => {
    const out = calc("token-cost", "--in-tokens", "250000", "--out-tokens", "60000", "--in-per-m", "3", "--out-per-m", "15",
      "--cached-in-tokens", "1000000", "--cached-in-per-m", "0.3", "--users", "100", "--currency", "USD").json();
    expect(out).toMatchObject({ per_user_input_cost: 0.75, per_user_cached_cost: 0.3, per_user_output_cost: 0.9, per_user_total_cost: 1.95, total_cost: 195 });
  });

  it("budget: line items, the total, the year and the cost per user", () => {
    const out = calc("budget", "--item", "server:2:40", "--item", "database:1:25.5", "--users", "50", "--currency", "EUR").json();
    expect(out).toMatchObject({ currency: "EUR", total: 105.5, total_per_year: 1266, per_user: 2.11 });
    expect(out.items).toEqual([
      { name: "server", quantity: 2, unit_cost: 40, cost: 80 },
      { name: "database", quantity: 1, unit_cost: 25.5, cost: 25.5 },
    ]);
    expect(calc("budget", "--item", "server-2-40").code).toBe(1);
  });

  it("budget: the year is twelve months only for a monthly budget, and other periods are refused", () => {
    expect(calc("budget", "--item", "hosting:1:100", "--period", "mo").json()).toMatchObject({ period: "mo", total: 100, total_per_year: 1200 });
    expect(calc("budget", "--item", "hosting:1:1200", "--period", "yr").json()).toMatchObject({ period: "yr", total: 1200, total_per_year: 1200 });
    const weekly = calc("budget", "--item", "hosting:1:10", "--period", "wk");
    expect(weekly.code).toBe(1);
    expect(weekly.out).toBe("");
    expect((JSON.parse(weekly.err) as { error: string }).error).toMatch(/budget.*--period mo or --period yr/);
  });

  it("npv: present values, NPV, and simple and discounted payback, with a negative first flow", () => {
    const out = calc("npv", "--rate", "0.1", "--flows", "-1000,500,500,500", "--currency", "USD").json();
    expect(out).toMatchObject({ npv: 243.43, undiscounted_sum: 500, payback_period: 2, discounted_payback_period: 3 });
    expect(calc("npv", "--rate", "0.1", "--flows", "-1000,100").json()).toMatchObject({ payback_period: null, discounted_payback_period: null });
  });

  it("npv: no payback when the running total never goes below zero, and the output says why", () => {
    for (const flows of ["500,500,500", "0,100", "500,-100,50"]) {
      const out = calc("npv", "--rate", "0.1", "--flows", flows).json();
      expect(out, flows).toMatchObject({ payback_period: null, discounted_payback_period: null });
      expect(out.payback_note, flows).toMatch(/never goes below zero/);
    }
    expect(calc("npv", "--rate", "0.1", "--flows", "-1000,500,500,500").json()).not.toHaveProperty("payback_note");
  });

  it("npv: payback counts from an outlay that comes after the first period", () => {
    const out = calc("npv", "--rate", "0", "--flows", "0,-1000,600,600").json();
    expect(out).toMatchObject({ payback_period: 3, discounted_payback_period: 3 });
    expect(out).not.toHaveProperty("payback_note");
    expect(calc("npv", "--rate", "0", "--flows", "500,-1000,600").json()).toMatchObject({ payback_period: 2 });
  });

  it("takes a negative value written without a leading zero (--rate -.5)", () => {
    const out = calc("npv", "--rate", "-.5", "--flows", "-.5,1");
    expect(out.code).toBe(0);
    expect(out.json()).toMatchObject({ rate: -0.5, cash_flows: [-0.5, 1], npv: 1.5 });
  });

  it("scenarios: low, base and high on one driver, with the break-even volume", () => {
    const out = calc("scenarios", "--price", "29", "--cogs", "6.5", "--users", "100", "--fixed-cost", "1500", "--currency", "USD").json();
    expect(out).toMatchObject({ vary: "users", unit_contribution: 22.5, breakeven_users: 66.67 });
    expect((out.scenarios as { case: string; users: number; net_after_fixed: number }[]).map((s) => [s.case, s.users, s.net_after_fixed])).toEqual([
      ["low", 70, 75], ["base", 100, 750], ["high", 140, 1650],
    ]);
    const byPrice = calc("scenarios", "--price", "20", "--cogs", "5", "--users", "10", "--vary", "price", "--low", "0.5", "--high", "2").json();
    expect((byPrice.scenarios as { price: number }[]).map((s) => s.price)).toEqual([10, 20, 40]);
  });

  it("scenarios: no break-even when each user loses money, even with no fixed cost", () => {
    for (const fixed of ["0", "500"]) {
      const out = calc("scenarios", "--price", "5", "--cogs", "8", "--users", "10", "--fixed-cost", fixed).json();
      expect(out, fixed).toMatchObject({ unit_contribution: -3, breakeven_users: null });
      expect(out.breakeven_note, fixed).toMatch(/price is not above the variable cost/);
    }
    expect(calc("scenarios", "--price", "10", "--cogs", "4", "--users", "10").json()).toMatchObject({ breakeven_users: 0 });
    expect(calc("scenarios", "--price", "10", "--cogs", "4", "--users", "10").json()).not.toHaveProperty("breakeven_note");
  });

  it("refuses bad input with a JSON error and a non-zero exit", () => {
    const missing = calc("runway", "--cash", "100");
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.err)).toEqual({ error: "--burn is required" });
    expect(calc("runway", "--cash", "abc", "--burn", "1").code).toBe(1);
    expect(calc("unit-econ", "--price", "10", "--cogs", "1", "--monthly-churn", "0").code).toBe(1);
    expect(calc("scenarios", "--price", "10", "--cogs", "1", "--users", "10", "--low", "1.2").code).toBe(1);
    expect(calc("nonsense").code).toBe(2);
    expect(calc("runway", "--cash", "1", "--burn", "1", "--bogus", "1").code).toBe(2);
  });
});

describe("break-down-a-request: scripts/check-plan.mjs", () => {
  const check = (...args: string[]) => run("break-down-a-request", "check-plan.mjs", args);
  const tmp = mkdtempSync(join(tmpdir(), "plan-check-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const step = (id: string, title: string, waits: string, status: string, extra = "") =>
    [`${id}. ${title}`, "   who: a teammate", "   result: a file", `   waits for: ${waits}`, `   status: ${status}`, extra].filter(Boolean).join("\n");
  function plan(name: string, ...steps: string[]) {
    const file = join(tmp, `${name}.txt`);
    writeFileSync(file, ["Plan: test", "Goal: one sentence", "Updated: 2026-01-01", "", ...steps, "", "Needs your decision:", "- 9. not a step", ""].join("\n"));
    return file;
  }

  it("prints usage on --help, and exits 2 with no file or a missing one", () => {
    expect(check("--help").out).toMatch(/node scripts\/check-plan\.mjs/);
    expect(check().code).toBe(2);
    expect(check(join(tmp, "nope.txt")).code).toBe(2);
  });

  it("passes the example of references/plan-format.md and names the steps that can start now", () => {
    const file = plan("ok",
      step("1", "Build the page", "none", "done"),
      step("2", "Write the copy", "none", "doing"),
      step("3", "Review steps 1 and 2", "1, 2", "todo"),
      step("4", "Wire the form", "1", "todo"),
      step("5", "Update the docs", "3 and 4", "todo"));
    const out = check(file, "--json").json();
    expect(out).toMatchObject({ ok: true, steps: 5, errors: [], counts: { todo: 3, doing: 1, done: 1, stuck: 0 } });
    expect(out.canStart).toEqual([{ id: "4", title: "Wire the form" }]);
    const text = check(file);
    expect(text.code).toBe(0);
    expect(text.out).toMatch(/^PASS: 5 steps/);
    expect(text.out).toMatch(/Can start now: 4\. Wire the form/);
  });

  it("fails on a duplicate number, an unknown step, a bad or missing status and a missing waits for", () => {
    const file = plan("bad",
      step("1", "One", "none", "todo"),
      step("1", "Again", "none", "todo"),
      step("2", "Two", "7", "finished"),
      "3. Three\n   who: x\n   result: y",
      step("4", "Four", "4", "todo"));
    const r = check(file, "--json");
    expect(r.code).toBe(1);
    const errors = (r.json().errors as string[]).join("\n");
    for (const want of [/step 1: the number is used twice/, /step 2: waits for 7, which is not a step/, /step 2: status "finished" is not one of todo, doing, done, stuck/,
      /step 3: has no status line/, /step 3: has no "waits for" line/, /step 4: waits for itself/])
      expect(errors).toMatch(want);
    expect(check(file).out).toMatch(/^FAIL/);
  });

  it("fails on a loop in waits for, reported once", () => {
    const r = check(plan("loop", step("1", "A", "3", "todo"), step("2", "B", "1", "todo"), step("3", "C", "2", "todo"), step("4", "D", "none", "todo")), "--json");
    expect(r.code).toBe(1);
    const errors = r.json().errors as string[];
    expect(errors.filter((e) => /loop/.test(e))).toEqual([expect.stringMatching(/loop in "waits for": 1 -> 3 -> 2 -> 1/)]);
  });

  it("fails on a file with no steps, and warns on a stuck step that does not say why", () => {
    expect(check(plan("empty"), "--json").json().errors).toEqual([expect.stringMatching(/no steps found/)]);
    const stuck = check(plan("stuck", step("1", "A", "none", "stuck"), step("2", "B", "none", "stuck", "   the API key is missing")), "--json").json();
    expect(stuck.ok).toBe(true);
    expect(stuck.warnings).toEqual([expect.stringMatching(/step 1: is stuck but does not say why/)]);
  });

  it("exits 2 with the usage line on a folder instead of a file, without a stack trace", () => {
    const dir = mkdtempSync(join(tmp, "a-folder-"));
    const r = check(dir);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/not a file: /);
    expect(r.err).toMatch(/Usage: node scripts\/check-plan\.mjs/);
    expect(r.err).not.toMatch(/\bat \S+ \(|EISDIR/);
  });

  it("reads steps from the Plan: line on, and skips numbered lines in fenced code blocks", () => {
    const file = join(tmp, "notes.md");
    writeFileSync(file, [
      "# Launch notes", "", "1. an intro list before the plan", "2. is not a step", "",
      "Plan: launch", "Goal: one sentence", "",
      step("1", "Build", "none", "done"),
      "```text", "1. sample output in a fence", "2. also not a step", "```",
      step("2", "Ship", "1", "todo"), "",
    ].join("\n"));
    const out = check(file, "--json").json();
    expect(out).toMatchObject({ ok: true, steps: 2, errors: [] });
    expect(out.canStart).toEqual([{ id: "2", title: "Ship" }]);
    // No Plan: line: the whole file is read, fences still skipped.
    const bare = join(tmp, "bare.md");
    writeFileSync(bare, ["~~~", "1. fenced", "~~~", step("1", "Only", "none", "todo"), ""].join("\n"));
    expect(check(bare, "--json").json()).toMatchObject({ ok: true, steps: 1 });
  });

  it("reads a plan kept inside a fenced block, the way references/plan-format.md shows it", () => {
    const file = join(tmp, "fenced-plan.md");
    writeFileSync(file, ["# Plan", "", "```text", "Plan: fenced", "", step("1", "A", "none", "todo"), step("2", "B", "1", "todo"), "```", "", "1. after the fence", ""].join("\n"));
    expect(check(file, "--json").json()).toMatchObject({ ok: true, steps: 2, canStart: [{ id: "1", title: "A" }] });
  });

  it("takes waits for written with step or steps, and a note in brackets after a status", () => {
    const out = check(plan("words",
      step("1", "A", "none", "done (merged)"),
      step("2", "B", "step 1", "Done (checked by the reviewer)"),
      step("3", "C", "steps 1, 2", "todo"),
      step("4", "D", "steps 1 and step 2", "todo"),
      step("5", "E", "Step 9", "todo (waiting on a key)")), "--json").json();
    expect(out.errors).toEqual(["step 5: waits for 9, which is not a step in the plan"]);
    expect(out.counts).toMatchObject({ done: 2, todo: 3 });
    expect(check(plan("bad-note", step("1", "A", "none", "finished (yes)")), "--json").json().errors).toEqual([
      expect.stringMatching(/step 1: status "finished \(yes\)" is not one of/),
    ]);
  });
});

describe("skill-craft: scripts/audit.mjs", () => {
  const audit = (...args: string[]) => run("skill-craft", "audit.mjs", args);
  const tmp = mkdtempSync(join(tmpdir(), "skill-audit-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const good = [
    "---",
    "name: tidy-notes",
    "description: Use this when the owner asks to tidy their notes.",
    "---",
    "",
    "# Tidy notes",
    "",
    "Read `references/checklist.md` first.",
    "",
    "## When unsure",
    "",
    "Ask the owner.",
    "",
  ].join("\n");

  function folder(name: string, skill: string, files: Record<string, string> = {}) {
    const dir = join(tmp, name);
    mkdirSync(join(dir, "references"), { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), skill);
    for (const [p, c] of Object.entries(files)) writeFileSync(join(dir, p), c);
    return dir;
  }

  it("prints usage on --help, and exits 2 with no target", () => {
    expect(audit("--help").out).toMatch(/node scripts\/audit\.mjs/);
    expect(audit().code).toBe(2);
  });

  it("passes a clean folder, and says a proposal carries the body only", () => {
    const r = audit(folder("tidy-notes", good, { "references/checklist.md": "- one\n" }), "--json");
    expect(r.code).toBe(0);
    const out = r.json();
    expect(out).toMatchObject({ ok: true, name: "tidy-notes", errors: [] });
    expect(out.notes).toEqual([expect.stringMatching(/proposal carries the name, description and body only/)]);
  });

  it("passes a single draft file", () => {
    const file = join(tmp, "draft.md");
    writeFileSync(file, good.replace("Read `references/checklist.md` first.", "Read the notes first."));
    expect(audit(file).code).toBe(0);
  });

  it("fails on the rules a skill row and a portable folder must keep", () => {
    const bad = [
      "---",
      "name: Tidy_Notes",
      "description: Tidies notes.",
      "---",
      "",
      "Read `references/missing.md`, then run ./scripts/x.mjs and open /Users/someone/notes or ../shared/a.md.",
      "token: ghp_" + "a".repeat(36),
      "",
    ].join("\n");
    const dir = folder("bad-skill", bad, { "references/unused.md": "x\n" });
    symlinkSync(join(dir, "references", "unused.md"), join(dir, "references", "link.md"));
    const r = audit(dir, "--json");
    expect(r.code).toBe(1);
    const errors = (r.json().errors as string[]).join("\n");
    for (const want of [/name .*lowercase/, /must start "Use this when"/, /names references\/missing\.md/, /ships references\/unused\.md/,
      /without an interpreter/, /machine path/, /outside the skill/, /secret/, /symlink/])
      expect(errors).toMatch(want);
  });

  it("counts support files only against the API's caps: 64 files and 1 MiB beside SKILL.md", () => {
    const refs = (n: number, content: (i: number) => string) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`references/r${String(i).padStart(2, "0")}.md`, content(i)]));
    const named = (files: Record<string, string>) => good.replace("Read `references/checklist.md` first.", Object.keys(files).map((p) => `\`${p}\``).join("\n"));
    const sixtyFour = refs(64, () => "x\n");
    const at64 = audit(folder("at-cap", named(sixtyFour).replace("name: tidy-notes", "name: at-cap"), sixtyFour), "--json").json();
    expect(at64.errors).toEqual([]);
    const sixtyFive = refs(65, () => "x\n");
    const over = audit(folder("over-cap", named(sixtyFive).replace("name: tidy-notes", "name: over-cap"), sixtyFive), "--json").json();
    expect((over.errors as string[]).join("\n")).toMatch(/more than 64 support files/);
    // Four files of 256 KiB are exactly 1 MiB of support files; SKILL.md is not part of that total.
    const full = refs(4, () => "a".repeat(256 * 1024));
    const mib = audit(folder("full-mib", named(full).replace("name: tidy-notes", "name: full-mib"), full), "--json").json();
    expect(mib).toMatchObject({ errors: [], bytes: 1024 * 1024 });
  });

  it("warns on a long body and on a missing When unsure section", () => {
    const long = good.replace("## When unsure", "## Later") + "line\n".repeat(160);
    const out = audit(folder("long-one", long.replace("name: tidy-notes", "name: long-one"), { "references/checklist.md": "x\n" }), "--json").json();
    expect(out.ok).toBe(true);
    expect((out.warnings as string[]).join("\n")).toMatch(/lines.*150[\s\S]*When unsure/);
  });

  it("warns on a front matter key no skill loader reads, and accepts the Market's own keys", () => {
    const extra = good.replace("name: tidy-notes", "name: unknown-keys\nprerequisites: ffmpeg\nallowed-tools: Bash");
    const out = audit(folder("unknown-keys", extra, { "references/checklist.md": "x\n" }), "--json").json();
    expect(out.ok).toBe(true);
    const warnings = (out.warnings as string[]).join("\n");
    expect(warnings).toMatch(/front matter key "prerequisites" is not read/);
    expect(warnings).toMatch(/front matter key "allowed-tools" is not read/);
    const market = ["---", "key: core/market-keys", "version: 1", "name: Market keys", "summary: s", "pitch: p",
      "description: Use this when testing.", "tags: [x]", "needs: []", "---", "", "# T", "", "## When unsure", "", "Ask.", ""].join("\n");
    const m = audit(folder("market-keys", market), "--json").json();
    expect((m.warnings as string[]).filter((w) => /front matter key/.test(w))).toEqual([]);
  });

  it("prints an approximate token count for the description, the body and the support files", () => {
    const dir = folder("token-count", good.replace("name: tidy-notes", "name: token-count"), { "references/checklist.md": "x".repeat(400) });
    const out = audit(dir, "--json").json();
    const body = good.slice(good.indexOf("---", 3) + 4);
    expect(out.tokens).toEqual({
      description: Math.ceil("Use this when the owner asks to tidy their notes.".length / 4),
      body: Math.ceil(body.length / 4),
      files: 100,
    });
    expect(audit(dir).out).toMatch(/about \d+ tokens: description \d+, body \d+, support files 100/);
  });

  it("checks the bundled skills themselves: each passes its own audit", () => {
    for (const s of catalog.bundle.skills) {
      const r = audit(join(skillsRoot, s.key.slice("core/".length)), "--json");
      expect(r.json().errors, s.key).toEqual([]);
    }
  });
});
