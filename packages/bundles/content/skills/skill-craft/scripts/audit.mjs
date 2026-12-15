#!/usr/bin/env node
// Audits a skill draft for the "Write and fix a skill" skill. Node built-ins only.
// The target is a folder holding SKILL.md (and maybe references/, scripts/, templates/, assets/)
// or a single Markdown file. Exit 0 when there are no errors (warnings allowed), 1 with errors,
// 2 on a usage mistake. `--json` prints the whole report as JSON. Warns on front matter keys no
// skill loader reads, and prints an approximate token count (description, body, support files).

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const USAGE = "Usage: node scripts/audit.mjs <skill-folder | draft.md> [--json]";

// A skill row's limits (name, description, body), and its support files' limits (SKILL.md is not
// one of them: it is the body).
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NAME_MAX = 64;
const DESCRIPTION_MAX = 1024;
const DESCRIPTION_SHORT = 260;
const BODY_MAX = 100_000;
const BODY_LINES = 150;
const FILES_MAX = 64;
const FILE_MAX_BYTES = 256 * 1024;
const FILES_MAX_BYTES = 1024 * 1024;
const FILE_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const SECRET_FILE_RE = /^id_(rsa|dsa|ecdsa|ed25519)|\.(env|pem|key|p12|pfx)$/;
// The front matter keys a skill loader reads: a space's skill (name, description) and a Market
// skill (the rest). Any other key is dropped on save, so what it says never reaches an agent.
const KNOWN_KEYS = new Set(["name", "description", "key", "version", "summary", "pitch", "tags", "needs"]);
// About four characters per token: a rough guide to what a skill costs each time it is read.
const approxTokens = (chars) => Math.ceil(chars / 4);
const TEXT_EXT = new Set([".md", ".txt", ".mjs", ".js", ".cjs", ".sh", ".json", ".yaml", ".yml", ".csv", ".html", ".css", ".svg"]);

// A file a skill names: a path under one of the support folders, with an extension.
const NAMED_RE = /(?<![\w./-])((?:references|scripts|templates|assets)\/[\w.-]+(?:\/[\w.-]+)*\.\w{1,8})/g;
const MACHINE_PATH_RE = /(?:^|[\s`'"(=])(?:\/(?:Users|home|root|Volumes)\/[\w.-]|~\/\.?[\w-]|[A-Za-z]:\\Users\\)/m;
const OUTSIDE_RE = /(?:^|[\s`'"(=/])\.\.[\\/]/m;
const BARE_SCRIPT_RE = /(?<![\w./-])\.\/scripts\/[\w.-]+/;
const INTERPRETER_RE = /\b(?:node|sh|bash|python3?)\s/;
const SECRET_RES = [
  /\bghp_[A-Za-z0-9]{36}\b/, /\bgithub_pat_[A-Za-z0-9_]{40,}/, /\bsk-[A-Za-z0-9_-]{20,}/, /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, /-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}/,
];

function frontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { data: {}, body: text, found: false };
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) data[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return { data, body: text.slice(m[0].length), found: true };
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = lstatSync(full);
    out.push({ full, name, st });
    if (st.isDirectory()) walk(full, out);
  }
  return out;
}

function checkText(rel, text, errors) {
  if (MACHINE_PATH_RE.test(text)) errors.push(`${rel}: holds a machine path (a home folder or a drive); use paths relative to the skill`);
  if (OUTSIDE_RE.test(text)) errors.push(`${rel}: reaches outside the skill through a parent folder (..); ship what it needs inside the folder`);
  if (SECRET_RES.some((re) => re.test(text))) errors.push(`${rel}: holds what looks like a secret (a token or a private key); remove it`);
  if (rel.endsWith(".md"))
    for (const line of text.split("\n"))
      if (BARE_SCRIPT_RE.test(line) && !INTERPRETER_RE.test(line))
        errors.push(`${rel}: runs a script without an interpreter ("${line.trim()}"); write node scripts/<name>.mjs`);
}

function checkScript(rel, full, errors) {
  const ext = extname(full);
  const cmd = [".mjs", ".js", ".cjs"].includes(ext) ? [process.execPath, ["--check", full]] : ext === ".sh" ? ["sh", ["-n", full]] : null;
  if (!cmd) return;
  const r = spawnSync(cmd[0], cmd[1], { encoding: "utf8" });
  if (r.status !== 0) errors.push(`${rel}: does not parse (${(r.stderr || r.error?.message || "").trim().split("\n")[0]})`);
}

function audit(target) {
  const errors = [];
  const warnings = [];
  const notes = [];
  const isFolder = statSync(target).isDirectory();
  const skillFile = isFolder ? join(target, "SKILL.md") : target;
  const files = [];
  let bytes = 0;
  let fileChars = 0;

  if (isFolder) {
    for (const { full, name, st } of walk(target)) {
      const rel = relative(target, full).split(sep).join("/");
      if (st.isSymbolicLink()) {
        errors.push(`${rel}: is a symlink; copy the file in instead`);
        continue;
      }
      if (name.startsWith(".")) {
        warnings.push(`${rel}: names starting with a dot are left out on install`);
        continue;
      }
      if (!FILE_NAME_RE.test(name)) errors.push(`${rel}: names may only use letters, digits, ".", "-" and "_"`);
      if (SECRET_FILE_RE.test(name)) errors.push(`${rel}: a key or environment file never ships with a skill`);
      if (!st.isFile() || rel === "SKILL.md") continue;
      bytes += st.size;
      if (st.size > FILE_MAX_BYTES) errors.push(`${rel}: larger than ${FILE_MAX_BYTES} bytes`);
      files.push(rel);
      let text;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(full));
      } catch {
        errors.push(`${rel}: is not UTF-8 text; a skill ships text files only`);
        continue;
      }
      fileChars += text.length;
      if (TEXT_EXT.has(extname(name))) checkText(rel, text, errors);
      if (rel.startsWith("scripts/")) checkScript(rel, full, errors);
    }
    if (files.length > FILES_MAX) errors.push(`more than ${FILES_MAX} support files`);
    if (bytes > FILES_MAX_BYTES) errors.push(`support files add up to more than ${FILES_MAX_BYTES} bytes`);
    if (!existsSync(skillFile)) {
      errors.push("SKILL.md is missing");
      return { ok: false, target, name: null, files, bytes, tokens: null, errors, warnings, notes };
    }
  }

  const text = readFileSync(skillFile, "utf8");
  const { data, body, found } = frontMatter(text);
  if (!found) errors.push("SKILL.md has no front matter (--- name and description ---)");
  for (const k of Object.keys(data))
    if (!KNOWN_KEYS.has(k)) warnings.push(`front matter key "${k}" is not read by the skill loader and is dropped; say it in the body instead`);
  // A Market skill's front matter holds its key (core/<slug>) and a display name; any other skill's
  // name is the slug itself.
  const name = data.key ? data.key.split("/").pop() : (data.name ?? "");
  if (!NAME_RE.test(name) || name.length > NAME_MAX)
    errors.push(`name "${name}" must be lowercase letters, digits and hyphens, at most ${NAME_MAX} characters`);
  else if (isFolder && name !== basename(resolve(target))) warnings.push(`name "${name}" differs from the folder name`);

  const description = data.description ?? "";
  if (!description.startsWith("Use this when")) errors.push('description must start "Use this when" and say when to use the skill');
  if (description.length > DESCRIPTION_MAX) errors.push(`description is longer than ${DESCRIPTION_MAX} characters`);
  else if (description.length > DESCRIPTION_SHORT) warnings.push(`description is over ${DESCRIPTION_SHORT} characters; keep it to one trigger line`);

  if (body.length > BODY_MAX) errors.push(`body is longer than ${BODY_MAX} characters`);
  const lines = body.split("\n").length;
  if (lines >= BODY_LINES) warnings.push(`body has ${lines} lines; keep it under ${BODY_LINES} and move depth to references/`);
  if (!/^# /m.test(body)) warnings.push("body has no # title");
  if (!/When unsure/.test(body)) warnings.push('body has no "When unsure" section');
  checkText("SKILL.md", body, errors);

  const named = new Set([...body.matchAll(NAMED_RE)].map((m) => m[1]));
  for (const p of named) {
    if (!isFolder) errors.push(`SKILL.md names ${p}, but a proposal carries the body only; put what it needs in the body`);
    else if (!files.includes(p)) errors.push(`SKILL.md names ${p}, but the folder does not have it`);
  }
  for (const p of files) if (!named.has(p)) errors.push(`ships ${p}, but SKILL.md never names it`);
  if (files.length)
    notes.push(
      `a proposal carries the name, description and body only: ${files.length} support file(s) here are set through the skills API or by the owner`,
    );

  const tokens = { description: approxTokens(description.length), body: approxTokens(body.length), files: approxTokens(fileChars) };
  return { ok: errors.length === 0, target, name, files, bytes, tokens, errors, warnings, notes };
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
  const target = parsed.positionals[0];
  if (!target || parsed.positionals.length > 1 || !existsSync(target)) {
    console.error(target ? `not found: ${target}\n${USAGE}` : USAGE);
    return 2;
  }
  const report = audit(target);
  if (parsed.values.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`${report.ok ? "PASS" : "FAIL"}: ${report.name || target} (${report.files.length} support files, ${report.bytes} bytes)`);
    const t = report.tokens;
    if (t) console.log(`  about ${t.description + t.body + t.files} tokens: description ${t.description}, body ${t.body}, support files ${t.files}`);
    for (const e of report.errors) console.log(`  error: ${e}`);
    for (const w of report.warnings) console.log(`  warning: ${w}`);
    for (const n of report.notes) console.log(`  note: ${n}`);
  }
  return report.ok ? 0 : 1;
}

process.exit(main(process.argv.slice(2)));
