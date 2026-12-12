import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import { HEALTH_TARGET, LARGE_FILE_LIMIT, SOURCES } from "./eslint-health-rules.mjs";
import {
  addedValues,
  changedPaths,
  computeImportGraphDelta,
  readTree,
  revision,
} from "./pr-import-graph.mjs";

const tsSource = (file) => SOURCES.some((glob) => path.posix.matchesGlob(file, glob));
const rustSource = /^(?:crates|src)\/.*\.rs$/;
const cargo = /(?:^|\/)Cargo\.toml$/;
const syntax = { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } };

function messagesOf(result) {
  const ruleCounts = new Map();
  for (const message of result.messages) {
    if (message.fatal) throw new Error(`${result.filePath}: ${message.message}`);
    if (Object.hasOwn(HEALTH_TARGET, message.ruleId)) {
      ruleCounts.set(message.ruleId, (ruleCounts.get(message.ruleId) ?? 0) + 1);
    }
  }
  return ruleCounts;
}

async function lintRules(eslint, path, text) {
  if (!text) return new Map();
  const [result] = await eslint.lintText(text, { filePath: path });
  return messagesOf(result);
}

export async function lintDelta(files) {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [{ files: ["**/*.{ts,tsx}"], languageOptions: syntax, rules: HEALTH_TARGET }],
    allowInlineConfig: false,
  });
  const rules = Object.keys(HEALTH_TARGET);
  const byRule = Object.fromEntries(rules.map((rule) => [rule, { added: 0, removed: 0, net: 0 }]));
  const byFile = [];
  for (const { path, oldPath, before, after } of files) {
    const left = await lintRules(eslint, oldPath ?? path, before);
    const right = await lintRules(eslint, path, after);
    const deltas = {};
    for (const rule of rules) {
      const net = (right.get(rule) ?? 0) - (left.get(rule) ?? 0);
      if (!net) continue;
      const added = Math.max(0, net);
      const removed = Math.max(0, -net);
      deltas[rule] = { added, removed, net };
      byRule[rule].added += added;
      byRule[rule].removed += removed;
      byRule[rule].net += net;
    }
    if (Object.keys(deltas).length) byFile.push({ path, byRule: deltas });
  }
  const warningsAdded = Object.values(byRule).reduce((sum, rule) => sum + rule.added, 0);
  const warningsRemoved = Object.values(byRule).reduce((sum, rule) => sum + rule.removed, 0);
  return {
    warningsAdded,
    warningsRemoved,
    netDelta: warningsAdded - warningsRemoved,
    byRule,
    byFile,
  };
}

function rustWithoutComments(text) {
  const tokens =
    /(?:br|cr|r)(#*)"[\s\S]*?"\1|"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])'|\/\/[^\r\n]*|\/\*/g;
  const nested = /\/\*|\*\//g;
  let start = 0;
  let output = "";
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    if (!token[0].startsWith("/")) continue;
    output += text.slice(start, token.index);
    if (token[0] === "/*") {
      let depth = 1;
      nested.lastIndex = tokens.lastIndex;
      while (depth) {
        const delimiter = nested.exec(text);
        if (!delimiter) return output;
        depth += delimiter[0] === "/*" ? 1 : -1;
      }
      tokens.lastIndex = nested.lastIndex;
      output += text.slice(token.index, nested.lastIndex).replace(/[^\r\n]/g, " ");
    }
    start = tokens.lastIndex;
  }
  return output + text.slice(start);
}

export function countSourceLines(text, lang, filePath) {
  if (lang === "rust")
    return rustWithoutComments(text)
      .split(/\r?\n/)
      .filter((line) => line.trim()).length;
  const { ast } = tseslint.parser.parseForESLint(text, {
    ...syntax.parserOptions,
    filePath,
    comment: true,
    range: true,
  });
  let offset = 0;
  let code = "";
  for (const {
    range: [start, end],
  } of ast.comments) {
    code += text.slice(offset, start) + text.slice(start, end).replace(/[^\r\n]/g, " ");
    offset = end;
  }
  return (code + text.slice(offset)).split(/\r?\n/).filter((line) => line.trim()).length;
}

const tomlString = `["']([^"']+)["']`;
const dependencyTable =
  /(?:^|\.)(?:dependencies|dev-dependencies|build-dependencies)(?:\.([\w-]+))?$/;

function tomlTables(text) {
  return text.split(/^\s*(?=\[)/m).flatMap((section) => {
    const table = /^\s*\[([^\n]+)\][^\n]*\n/.exec(section);
    return table ? [[table[1], section.slice(table[0].length)]] : [];
  });
}

function assignments(text) {
  return [...text.matchAll(/^[ \t]*["']?([\w-]+)["']?[ \t]*=[ \t]*(\{[^}]*\}|[^\r\n]*)/gm)].map(
    (match) => [match[1], match[2]],
  );
}

function manifestDependencies(tables, accept) {
  const dependencies = [];
  for (const [header, data] of tables) {
    if (!accept(header)) continue;
    const table = dependencyTable.exec(header);
    if (!table) continue;
    if (table[1]) dependencies.push([table[1], data]);
    else dependencies.push(...assignments(data));
  }
  return dependencies;
}

function workspacePatterns(workspace, field) {
  const array = new RegExp(`^[ \\t]*${field}[ \\t]*=[ \\t]*\\[([^\\]]*)\\]`, "m").exec(
    workspace,
  )?.[1];
  return array ? [...array.matchAll(new RegExp(tomlString, "g"))].map((match) => match[1]) : [];
}

export function rustEdges(files) {
  const manifests = new Map(
    [...files].filter(([file]) => cargo.test(file)).map(([file, text]) => [file, tomlTables(text)]),
  );
  const root = manifests.get("Cargo.toml") ?? [];
  const workspace = root.find(([header]) => header === "workspace")?.[1] ?? "";
  const members = workspacePatterns(workspace, "members");
  const excluded = workspacePatterns(workspace, "exclude");
  const inherits = new Map(manifestDependencies(root, (header) => header.startsWith("workspace.")));
  const names = new Map();
  for (const [file, tables] of manifests) {
    const dir = path.posix.dirname(file);
    if (excluded.some((pattern) => path.posix.matchesGlob(dir, pattern))) continue;
    if (
      dir !== "." &&
      members.length &&
      !members.some((pattern) => path.posix.matchesGlob(dir, pattern))
    )
      continue;
    const section = tables.find(([header]) => header === "package")?.[1] ?? "";
    const name = new RegExp(`^[ \\t]*name[ \\t]*=[ \\t]*${tomlString}`, "m").exec(section)?.[1];
    if (name) names.set(file, name);
  }
  const memberNames = new Set(names.values());
  const edges = new Map();
  for (const [file, fromPkg] of names) {
    for (const [name, declaration] of manifestDependencies(
      manifests.get(file),
      (header) => !header.startsWith("workspace."),
    )) {
      const inherited = /\bworkspace\s*=\s*true\b/.test(declaration);
      const config = inherited ? inherits.get(name) : declaration;
      if (config === undefined) continue;
      const relative = new RegExp(`\\bpath\\s*=\\s*${tomlString}`).exec(config)?.[1];
      const alias = new RegExp(`\\bpackage\\s*=\\s*${tomlString}`).exec(config)?.[1];
      const dir = inherited ? "." : path.posix.dirname(file);
      const toPkg = relative
        ? names.get(path.posix.join(dir, relative, "Cargo.toml"))
        : (alias ?? name);
      if (memberNames.has(toPkg) && fromPkg !== toPkg) {
        edges.set(JSON.stringify([fromPkg, toPkg]), { fromPkg, toPkg, kind: "cargo_toml" });
      }
    }
  }
  return [...edges.keys()].sort().map((key) => edges.get(key));
}

function rustGraph(before, after) {
  const key = (edge) => JSON.stringify([edge.fromPkg, edge.toPkg]);
  const left = new Map(rustEdges(before).map((edge) => [key(edge), edge]));
  const right = new Map(rustEdges(after).map((edge) => [key(edge), edge]));
  return {
    newCrossPackageEdges: addedValues(left, right),
    removedCrossPackageEdges: addedValues(right, left),
    packageEdgeViolations: [],
    fanOutDelta: [],
    maxFanOutDelta: 0,
    maxFanOutAfter: 0,
    newCycles: [],
  };
}

export async function computeStaticDelta({ cwd = process.cwd(), base, head, lang = "auto" }) {
  base = revision(cwd, base);
  head = revision(cwd, head);
  if (lang === "auto") {
    const root = readTree(
      cwd,
      head,
      (file) => file === "eslint.config.js" || file === "Cargo.toml",
    );
    lang = root.has("eslint.config.js") ? "ts" : root.has("Cargo.toml") ? "rust" : "generic";
  }
  if (!["ts", "rust", "generic"].includes(lang)) throw new Error(`Unknown language: ${lang}`);
  const isSource = (file) =>
    file && (lang === "ts" ? tsSource(file) : lang === "rust" && rustSource.test(file));
  const changed = changedPaths(cwd, base, head).filter(
    ({ oldPath, newPath }) => isSource(oldPath) || isSource(newPath),
  );
  const oldPaths = new Set(changed.map(({ oldPath }) => oldPath).filter(isSource));
  const newPaths = new Set(changed.map(({ newPath }) => newPath).filter(isSource));
  const before = readTree(
    cwd,
    base,
    (file) => oldPaths.has(file) || (lang === "rust" && cargo.test(file)),
  );
  const after = readTree(
    cwd,
    head,
    (file) => newPaths.has(file) || (lang === "rust" && cargo.test(file)),
  );
  const files = changed.map(({ oldPath, newPath }) => ({
    path: isSource(newPath) ? newPath : oldPath,
    oldPath,
    before: before.get(oldPath) ?? "",
    after: after.get(newPath) ?? "",
  }));
  const largeFiles = files
    .map((file) => {
      const linesBefore = countSourceLines(file.before, lang, file.oldPath ?? file.path);
      const linesAfter = countSourceLines(file.after, lang, file.path);
      return { path: file.path, linesBefore, linesAfter, linesDelta: linesAfter - linesBefore };
    })
    .filter(({ linesAfter }) => linesAfter > LARGE_FILE_LIMIT);
  return {
    lang,
    eslint: lang === "ts" ? await lintDelta(files) : null,
    ...(lang !== "ts" ? { eslintUnavailableReason: `not_applicable_${lang}` } : {}),
    largeFiles,
    largeFilesGrown: largeFiles.filter(({ linesDelta }) => linesDelta > 0).length,
    importGraph:
      lang === "ts"
        ? computeImportGraphDelta({ cwd, base, head })
        : lang === "rust"
          ? rustGraph(before, after)
          : null,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      cwd: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      lang: { type: "string" },
    },
  });
  process.stdout.write(JSON.stringify(await computeStaticDelta(values)) + "\n");
}
