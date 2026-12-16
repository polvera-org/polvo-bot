#!/usr/bin/env node
// Checks a plan written in the plain-list format of references/plan-format.md, for the
// "Break down a request" skill. Node built-ins only.
// Errors: a step number used twice, a "waits for" naming a step that does not exist, a loop in
// "waits for", a missing or unknown status, a step with no "waits for" line. Prints the steps that
// can start now (status todo, everything they wait for done). Exit 0 with no errors, 1 with errors,
// 2 on a usage mistake. `--json` prints the whole report as JSON.
// Steps are read from the first "Plan:" line on (the whole file when there is none), skipping
// fenced code blocks; a plan kept inside a fenced block is read up to that block's end.

import { readFileSync, statSync } from "node:fs";
import { parseArgs } from "node:util";

const USAGE = "Usage: node scripts/check-plan.mjs <plan-file> [--json]";
const STATUSES = new Set(["todo", "doing", "done", "stuck"]);
const STEP_RE = /^(\d+)\.\s+(.*)$/;
const FIELD_RE = /^\s+(who|result|waits for|status):\s*(.*)$/i;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
// A status may carry a short note in brackets: "done (merged)".
const STATUS_RE = /^(\S+)\s*(?:\([^)]*\))?$/;

// The lines that hold the plan: from the first "Plan:" line on, outside fenced code blocks. When
// the "Plan:" line is itself inside a fenced block, the plan is that block, up to its closing fence.
function planLines(text) {
  const lines = text.split(/\r?\n/);
  let fence = null;
  const inFence = lines.map((line) => {
    const m = FENCE_RE.exec(line);
    if (fence === null && m) {
      fence = m[1];
      return "fence";
    }
    if (fence !== null && m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) {
      fence = null;
      return "fence";
    }
    return fence !== null;
  });
  const start = lines.findIndex((line, i) => inFence[i] !== "fence" && /^plan:/i.test(line.trim()));
  if (start >= 0 && inFence[start] === true) {
    const out = [];
    for (let i = start + 1; i < lines.length && inFence[i] === true; i++) out.push(lines[i]);
    return out;
  }
  return lines.slice(start + 1).filter((_, i) => inFence[start + 1 + i] === false);
}

function parse(text) {
  const steps = [];
  let current = null;
  let afterStuck = false;
  for (const line of planLines(text)) {
    if (/^needs your decision:/i.test(line.trim())) break;
    const step = STEP_RE.exec(line);
    if (step) {
      current = { id: step[1], title: step[2].trim(), fields: {}, why: "" };
      steps.push(current);
      afterStuck = false;
      continue;
    }
    if (!current) continue;
    const field = FIELD_RE.exec(line);
    if (field) {
      current.fields[field[1].toLowerCase()] = field[2].trim();
      afterStuck = field[1].toLowerCase() === "status" && statusWord(field[2]) === "stuck";
      continue;
    }
    if (afterStuck && line.trim()) current.why = line.trim();
    afterStuck = false;
  }
  return steps;
}

function statusWord(raw) {
  const text = raw.trim().toLowerCase();
  return STATUS_RE.exec(text)?.[1] ?? text;
}

// "1, 2", "1 and 2", "step 1", "steps 1 and 2": the numbers, without the words around them.
function waitsFor(raw) {
  const text = raw.trim().toLowerCase();
  if (text === "" || text === "none" || text === "-") return [];
  return text.split(/\s*(?:,|\band\b|\s)\s*/).filter((t) => t && t !== "step" && t !== "steps");
}

function check(text) {
  const errors = [];
  const warnings = [];
  const steps = parse(text);
  if (steps.length === 0) errors.push('no steps found: write each step as "1. <title>" with indented who, result, waits for and status lines');

  const byId = new Map();
  for (const s of steps) {
    if (byId.has(s.id)) errors.push(`step ${s.id}: the number is used twice ("${byId.get(s.id).title}" and "${s.title}")`);
    else byId.set(s.id, s);
  }

  for (const s of steps) {
    const status = statusWord(s.fields.status ?? "");
    if (!s.fields.status) errors.push(`step ${s.id}: has no status line; use one of ${[...STATUSES].join(", ")}`);
    else if (!STATUSES.has(status)) errors.push(`step ${s.id}: status "${s.fields.status}" is not one of ${[...STATUSES].join(", ")}`);
    s.status = status;
    if (status === "stuck" && !s.why) warnings.push(`step ${s.id}: is stuck but does not say why on the next line`);
    if (s.fields["waits for"] === undefined) {
      errors.push(`step ${s.id}: has no "waits for" line; write "waits for: none" when it waits for nothing`);
      s.deps = [];
    } else s.deps = waitsFor(s.fields["waits for"]);
    for (const d of s.deps) {
      if (!byId.has(d)) errors.push(`step ${s.id}: waits for ${d}, which is not a step in the plan`);
      else if (d === s.id) errors.push(`step ${s.id}: waits for itself`);
    }
    if (!s.fields.who) warnings.push(`step ${s.id}: says nobody under "who"`);
    if (!s.fields.result) warnings.push(`step ${s.id}: names no result`);
  }

  // A loop: following "waits for" from a step comes back to it.
  const state = new Map();
  const reported = new Set();
  const visit = (id, path) => {
    state.set(id, "open");
    for (const d of byId.get(id).deps) {
      if (!byId.has(d) || d === id) continue;
      if (state.get(d) === "open") {
        const loop = [...path.slice(path.indexOf(d)), d];
        const key = [...new Set(loop)].sort().join(",");
        if (!reported.has(key)) {
          reported.add(key);
          errors.push(`loop in "waits for": ${loop.join(" -> ")}`);
        }
      } else if (!state.has(d)) visit(d, [...path, d]);
    }
    state.set(id, "closed");
  };
  for (const id of byId.keys()) if (!state.has(id)) visit(id, [id]);

  const canStart = [...byId.values()]
    .filter((s) => s.status === "todo" && s.deps.every((d) => byId.get(d)?.status === "done"))
    .map((s) => ({ id: s.id, title: s.title }));
  const counts = Object.fromEntries([...STATUSES].map((st) => [st, steps.filter((s) => s.status === st).length]));

  return { ok: errors.length === 0, steps: steps.length, counts, canStart, errors, warnings };
}

function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { json: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    return 2;
  }
  if (parsed.values.help) {
    console.log(USAGE);
    return 0;
  }
  const file = parsed.positionals[0];
  if (!file || parsed.positionals.length > 1) {
    console.error(USAGE);
    return 2;
  }
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) {
    console.error(`${stat ? "not a file" : "not found"}: ${file}\n${USAGE}`);
    return 2;
  }
  const report = check(readFileSync(file, "utf8"));
  if (parsed.values.json) console.log(JSON.stringify(report, null, 2));
  else {
    const { todo, doing, done, stuck } = report.counts;
    console.log(`${report.ok ? "PASS" : "FAIL"}: ${report.steps} steps (${todo} todo, ${doing} doing, ${done} done, ${stuck} stuck)`);
    for (const e of report.errors) console.log(`  error: ${e}`);
    for (const w of report.warnings) console.log(`  warning: ${w}`);
    if (report.ok)
      console.log(report.canStart.length ? `Can start now: ${report.canStart.map((s) => `${s.id}. ${s.title}`).join("; ")}` : "Can start now: nothing");
  }
  return report.ok ? 0 : 1;
}

process.exit(main(process.argv.slice(2)));
