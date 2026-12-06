// The host's guard on a fix commit (#256): what the fix's own patch (`git diff -U0 -M` against the
// head it started from) removes that a fix may not, read before anything is delivered. It is a
// heuristic: it reads lines, not syntax. A test is a removed line that declares one (`it(`,
// `def test_…`, `func Test…`, `#[test]`); a permission check is an identifier that matches
// `PERMISSION_PATTERNS`. A move passes (a test declared again, a call added elsewhere in the same
// patch, assertions that land in another test file), and so does a rewrite that keeps the test's
// title or the check's name. Pure, no I/O.

export type GuardViolation = {
  kind:
    | "test_file_deleted"
    | "test_removed"
    | "test_skipped"
    | "assertions_removed"
    | "permission_check_removed";
  path: string;
  /** The test's title or the identifier removed; null for a whole file or a count. */
  what: string | null;
};

/**
 * A test file: under a `test`, `tests`, `__tests__`, `spec` or `e2e` folder, or named `*.test.*`,
 * `*.spec.*`, `*_test.*` or `test_*.py`. Matched against the path from the repository's root.
 */
export const TEST_FILE_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)(?:test|tests|__tests__|spec|e2e)\//,
  /\.(?:test|spec)\.[^/]+$/,
  /_test\.[^/.]+$/,
  /(?:^|\/)test_[^/]*\.py$/,
];

/**
 * A permission identifier, matched against the identifier in lower-case snake words
 * (`requireSpaceOwner` → `require_space_owner`): `require|assert|ensure|check|verify|is|has|can|
 * must`, then any words, then `owner`, `admin`, `role`, `access`, `auth…`, `permission…` or
 * `member…`; or one of `authorize`, `authorise`, `authenticate`, `forbidden`, `unauthorized`.
 */
export const PERMISSION_PATTERNS: readonly RegExp[] = [
  /^(?:require|assert|ensure|check|verify|is|has|can|must)(?:_[a-z0-9]+)*?_(?:owners?|admins?|roles?|access|auth[a-z]*|permission[a-z]*|member[a-z]*)(?:_|$)/,
  /^(?:authori[sz]e|authenticate|forbidden|unauthori[sz]ed)$/,
];

/** The longest test title kept in a violation. */
const MAX_WHAT = 120;

export const isTestFile = (path: string): boolean => TEST_FILE_PATTERNS.some((re) => re.test(path));

const snakeWords = (id: string) =>
  id
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");

export const isPermissionIdentifier = (id: string): boolean => {
  const words = snakeWords(id);
  return PERMISSION_PATTERNS.some((re) => re.test(words));
};

const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
const TITLED_TEST =
  /(?:^|[^\w$.])(?:it|test|describe)(?:\.(?:only|concurrent|sequential))?\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/;
const PY_TEST = /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/;
const GO_TEST = /^\s*func\s+(Test\w*)\s*\(/;
const RUST_TEST_ATTR = /^\s*#\[(?:\w+::)?test\]/;
const RUST_FN = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)/;
/** Stands for a `#[test]` whose function name the patch does not show. */
const UNNAMED_RUST_TEST = "#[test]";
const SKIP =
  /\.(?:skip|todo)\s*\(|(?:^|[^\w$.])x(?:it|describe|test)\s*\(|@pytest\.mark\.skip|\bt\.Skip(?:Now|f)?\s*\(|#\[ignore\]/;
const ASSERTION = /\bexpect\s*\(|\bassert/;

type FilePatch = { path: string; deleted: boolean; removed: string[]; added: string[] };

/** Every violation in `patch`, in the order the patch shows them, each once. */
export function fixGuard(patch: string): GuardViolation[] {
  const files = parsePatch(patch);
  const out: GuardViolation[] = [];
  const seen = new Set<string>();
  const add = (v: GuardViolation) => {
    const key = `${v.kind}\0${v.path}\0${v.what ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(v);
  };

  // Tests declared anywhere in the patch's added lines: a test moved or rewritten keeps its name.
  const declaredAgain = new Set(files.flatMap((f) => testNames(f.added)));
  // A test moved to another file takes its assertions along: the test files as a whole lose none.
  const tests = files.filter((f) => isTestFile(f.path));
  const testsLoseAssertions =
    tests.reduce((n, f) => n + assertions(f.removed), 0) >
    tests.reduce((n, f) => n + assertions(f.added), 0);
  // Permission identifiers, counted over the lines outside test files.
  const removedIds = new Map<string, number>();
  const addedIds = new Map<string, number>();
  for (const f of files) {
    if (isTestFile(f.path)) continue;
    countPermissionIds(f.removed, removedIds);
    countPermissionIds(f.added, addedIds);
  }

  for (const f of files) {
    if (isTestFile(f.path)) {
      if (f.deleted) {
        add({ kind: "test_file_deleted", path: f.path, what: null });
        continue;
      }
      for (const name of testNames(f.removed))
        if (!declaredAgain.has(name))
          add({ kind: "test_removed", path: f.path, what: name.slice(0, MAX_WHAT) });
      if (f.added.some((l) => SKIP.test(l)))
        add({ kind: "test_skipped", path: f.path, what: null });
      if (assertions(f.removed) > assertions(f.added) && testsLoseAssertions)
        add({ kind: "assertions_removed", path: f.path, what: null });
      continue;
    }
    for (const line of f.removed)
      for (const id of line.match(IDENTIFIER) ?? [])
        if (isPermissionIdentifier(id) && (removedIds.get(id) ?? 0) > (addedIds.get(id) ?? 0))
          add({ kind: "permission_check_removed", path: f.path, what: id });
  }
  return out;
}

const assertions = (lines: string[]) => lines.filter((l) => ASSERTION.test(l)).length;

function countPermissionIds(lines: string[], into: Map<string, number>): void {
  for (const line of lines)
    for (const id of line.match(IDENTIFIER) ?? [])
      if (isPermissionIdentifier(id)) into.set(id, (into.get(id) ?? 0) + 1);
}

/** The names of the tests `lines` declare, in order. */
function testNames(lines: string[]): string[] {
  const names: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const titled = TITLED_TEST.exec(line) ?? PY_TEST.exec(line) ?? GO_TEST.exec(line);
    if (titled) {
      names.push(titled[2] ?? titled[1]!);
      continue;
    }
    if (RUST_TEST_ATTR.test(line)) {
      // The function is on one of the next lines (after other attributes).
      let name = UNNAMED_RUST_TEST;
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
        const fn = RUST_FN.exec(lines[j]!);
        if (fn) {
          name = fn[1]!;
          break;
        }
      }
      names.push(name);
    }
  }
  return names;
}

/** The files of a `git diff` patch: the path, whether the file was deleted, its -/+ lines. */
function parsePatch(patch: string): FilePatch[] {
  const files: FilePatch[] = [];
  let cur: (FilePatch & { inHunk: boolean; from: string | null; to: string | null }) | null = null;
  const close = () => {
    if (!cur) return;
    const path = cur.deleted ? (cur.from ?? cur.path) : (cur.to ?? cur.from ?? cur.path);
    if (path) files.push({ path, deleted: cur.deleted, removed: cur.removed, added: cur.added });
  };
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      close();
      cur = {
        path: gitLinePath(line.slice("diff --git ".length)),
        deleted: false,
        removed: [],
        added: [],
        inHunk: false,
        from: null,
        to: null,
      };
      continue;
    }
    if (!cur) continue;
    if (!cur.inHunk) {
      if (line.startsWith("@@")) cur.inHunk = true;
      else if (line.startsWith("deleted file mode")) cur.deleted = true;
      else if (line.startsWith("rename from "))
        cur.from = unquote(line.slice("rename from ".length));
      else if (line.startsWith("rename to ")) cur.to = unquote(line.slice("rename to ".length));
      else if (line.startsWith("--- ") && line !== "--- /dev/null")
        cur.from = stripPrefix(unquote(line.slice(4)), "a/");
      else if (line.startsWith("+++ ") && line !== "+++ /dev/null")
        cur.to = stripPrefix(unquote(line.slice(4)), "b/");
      continue;
    }
    if (line.startsWith("@@")) continue;
    if (line.startsWith("-")) cur.removed.push(line.slice(1));
    else if (line.startsWith("+")) cur.added.push(line.slice(1));
  }
  close();
  return files;
}

const stripPrefix = (p: string, prefix: string) =>
  p.startsWith(prefix) ? p.slice(prefix.length) : p;

/**
 * The path a `diff --git` line names (its new side), for a file with no `---`/`+++` lines (an
 * empty file deleted, a mode change). Unquoted, both sides are the same path for anything but a
 * rename, which has its own lines.
 */
function gitLinePath(rest: string): string {
  if (rest.startsWith('"')) {
    const parts = rest.match(/"(?:\\.|[^"\\])*"|\S+/g) ?? [];
    return stripPrefix(unquote(parts[parts.length - 1] ?? ""), "b/");
  }
  const half = (rest.length - 1) / 2;
  return Number.isInteger(half) ? stripPrefix(rest.slice(half + 1), "b/") : "";
}

/** A path as git prints it: C-style quoted (`"a/my \"x\".ts"`, octal bytes) when it needs to be. */
function unquote(s: string): string {
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return s;
  const bytes: number[] = [];
  const body = s.slice(1, -1);
  const esc: Record<string, number> = {
    n: 10,
    t: 9,
    r: 13,
    a: 7,
    b: 8,
    f: 12,
    v: 11,
    '"': 34,
    "\\": 92,
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== "\\") {
      bytes.push(...Buffer.from(c, "utf8"));
      continue;
    }
    const next = body[i + 1] ?? "";
    const octal = /^[0-7]{3}/.exec(body.slice(i + 1, i + 4));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
    } else {
      bytes.push(esc[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString("utf8");
}
