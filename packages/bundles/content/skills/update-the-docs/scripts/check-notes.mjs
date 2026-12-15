#!/usr/bin/env node
// Checks a folder of markdown notes, such as the space's shared folder. Node only, no packages.
//
//   node scripts/check-notes.mjs <folder> [--max-age-days 90] [--json] [--today YYYY-MM-DD]
//
// Errors (exit 1): INDEX.md missing, a relative link that points nowhere, a "Last verified"
// date that is not a real date. Warnings (exit 0): a file INDEX.md does not list, INDEX.md over
// the lines agents are shown, a note with no "Last verified" date, one older than
// --max-age-days, one dated in the future, a symlink (never followed, so not checked).
// Exit 2: bad arguments. Skips archive/ at the top and names starting with a dot.
// INDEX.md may name a file from the folder itself (`notes/a.md`) or from one level up, starting with
// the folder's own name (`context/notes/a.md` in context/INDEX.md): both count as listed.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const USAGE = "Usage: node scripts/check-notes.mjs <folder> [--max-age-days 90] [--json] [--today YYYY-MM-DD]";
const INDEX = "INDEX.md";
const INDEX_MAX_LINES = 200;
const DAY_MS = 86_400_000;

const INLINE_LINK = /!?\[[^\]]*\]\(([^)]*)\)/g;
const REFERENCE_LINK = /^ {0,3}\[[^\]]+\]:\s*(\S+)/gm;
const LAST_VERIFIED = /^[\s>*_-]*last[ _-]verified[\s*_]*:[\s*_]*["']?([^\s"'*]+)/im;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** A YYYY-MM-DD string as UTC milliseconds, or null when it is not a real calendar date. */
function dayMs(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = Date.parse(`${s}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== s) return null;
  return ms;
}

function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s; // not percent-encoded after all: keep it as written
  }
}

/** A link's target as a path: no <>, title, anchor or query. Empty for web links and anchors. */
function linkPath(raw) {
  let t = raw.trim();
  if (t.startsWith("<")) t = t.slice(1, t.indexOf(">") === -1 ? undefined : t.indexOf(">"));
  else t = t.split(/\s+/, 1)[0] ?? "";
  if (!t || t.startsWith("#") || SCHEME.test(t)) return "";
  return decode(t.split("#", 1)[0].split("?", 1)[0]);
}

/** Markdown text without fenced code blocks and inline code, where links are only examples. */
function prose(text) {
  const out = [];
  let fence = null;
  for (const line of text.split("\n")) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      out.push("");
    } else if (m) {
      fence = m[1];
      out.push("");
    } else out.push(line.replace(/`[^`]*`/g, ""));
  }
  return out.join("\n");
}

function links(text) {
  const body = prose(text);
  return [...body.matchAll(INLINE_LINK), ...body.matchAll(REFERENCE_LINK)].map((m) => linkPath(m[1])).filter(Boolean);
}

/**
 * Every file under root, as sorted /-separated paths, leaving out archive/ and dot names. Symlinks
 * are not followed: they come back apart, so the report can name them.
 */
function listFiles(root) {
  const files = [];
  const symlinks = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      if (name.startsWith(".")) continue;
      const full = path.join(dir, name);
      const rel = path.relative(root, full).split(path.sep).join("/");
      if (rel === "archive") continue;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) symlinks.push(rel);
      else if (st.isDirectory()) walk(full);
      else if (st.isFile()) files.push(rel);
    }
  };
  walk(root);
  return { files: files.sort(), symlinks: symlinks.sort() };
}

/** The paths INDEX.md names: link targets, code spans and bare words, relative to the folder. */
function indexedPaths(indexText) {
  const named = new Set(links(indexText));
  for (const m of indexText.matchAll(/`([^`]+)`/g)) named.add(m[1].trim());
  for (const w of indexText.split(/[\s()[\]<>`"',;*|]+/)) if (w) named.add(decode(w));
  return new Set([...named].map((p) => p.replace(/^\.\//, "").split("#", 1)[0]));
}

function checkNotes(folder, { maxAgeDays = 90, today = new Date().toISOString().slice(0, 10) } = {}) {
  const root = path.resolve(folder);
  const todayMs = dayMs(today);
  const errors = [];
  const warnings = [];
  const { files, symlinks } = listFiles(root);
  const own = `${path.basename(root)}/`;

  const hasIndex = files.includes(INDEX);
  let indexed = new Set();
  if (!hasIndex) errors.push(`${INDEX} is missing`);
  else {
    const text = fs.readFileSync(path.join(root, INDEX), "utf8");
    indexed = indexedPaths(text);
    const lines = text.replace(/\n$/, "").split("\n").length;
    if (lines > INDEX_MAX_LINES)
      warnings.push(`${INDEX}: ${lines} lines; only the first ${INDEX_MAX_LINES} are shown to agents`);
  }

  for (const rel of files) {
    if (hasIndex && rel !== INDEX && !indexed.has(rel) && !indexed.has(own + rel))
      warnings.push(`${rel}: not listed in ${INDEX}`);
    if (!rel.toLowerCase().endsWith(".md")) continue;
    const text = fs.readFileSync(path.join(root, rel), "utf8");

    for (const target of links(text)) {
      const resolved = path.resolve(path.dirname(path.join(root, rel)), target);
      if (!fs.existsSync(resolved)) errors.push(`${rel}: link to ${target} points nowhere`);
    }

    if (rel === INDEX) continue;
    const m = LAST_VERIFIED.exec(text);
    if (!m) {
      warnings.push(`${rel}: no Last verified date`);
      continue;
    }
    const ms = dayMs(m[1]);
    if (ms === null) errors.push(`${rel}: Last verified ${m[1]} is not a real date`);
    else if (ms > todayMs) warnings.push(`${rel}: Last verified ${m[1]} is in the future`);
    else {
      const age = Math.round((todayMs - ms) / DAY_MS);
      if (age > maxAgeDays) warnings.push(`${rel}: Last verified ${m[1]} is ${age} days old (limit ${maxAgeDays})`);
    }
  }

  for (const rel of symlinks) warnings.push(`${rel}: is a symlink; not followed or checked (copy the note in, or link to it)`);

  return { ok: errors.length === 0, checked: files.length, errors, warnings };
}

function main(argv) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "max-age-days": { type: "string", default: "90" },
        today: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = args;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const fail = (why) => {
    console.error(`${why}\n${USAGE}`);
    return 2;
  };
  if (positionals.length !== 1) return fail("Give exactly one folder.");
  const folder = positionals[0];
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return fail(`${folder} is not a folder.`);
  if (!/^\d+$/.test(values["max-age-days"])) return fail("--max-age-days takes a whole number of days.");
  if (values.today !== undefined && dayMs(values.today) === null) return fail("--today takes a date, YYYY-MM-DD.");

  const report = checkNotes(folder, { maxAgeDays: Number(values["max-age-days"]), today: values.today });
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    const n = (k, word) => `${k} ${word}${k === 1 ? "" : "s"}`;
    console.log(
      `${report.ok ? "PASS" : "FAIL"}: ${n(report.checked, "file")} checked, ${n(report.errors.length, "error")}, ${n(report.warnings.length, "warning")}`,
    );
    for (const e of report.errors) console.log(`  ERROR ${e}`);
    for (const w of report.warnings) console.log(`  WARN  ${w}`);
  }
  return report.ok ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
