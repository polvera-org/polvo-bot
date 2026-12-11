// Whether a command line only reads (#365): a short list of commands that read and never write,
// run, move or delete, joined by `|`, `&&`, `||`, `;` or a newline. The permission checks use it to
// let such a command name a control file in its text (a search pattern, a folder it lists)
// without being refused for it; it is then asked or allowed like any other command.
//
// The line is split the way a POSIX shell splits it, and anything this does not read whole is not
// read-only (fail closed): an expansion (`$`, a backquote), a glob or brace that the shell would
// replace with names, a subshell or group, a background `&`, a comment, an assignment, a
// redirection other than to `/dev/null` or `2>&1`, an unclosed quote. A string check of the text,
// like the rule it serves: a shell function or alias defined by an earlier command is not seen.
//
// The same split gives the words of any command line a control-file check reads (#387,
// `wordsOutsideText`): every word but the value of a known text option, so a comment's body or a
// commit's message may name a control file while the command's own paths are still read.

/**
 * Commands that only read, by bare name (a path such as `./grep` may be anything). Their options
 * that run or write: `find`'s actions (`FIND_ACTIONS`) and ripgrep's options that run a program
 * (`RG_RUNS`).
 */
const READERS = new Set(["grep", "egrep", "fgrep", "rg", "ls", "cat", "find", "head", "tail", "wc"]);
/** `find` actions that run a program, delete or write a file. */
const FIND_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprint0", "-fprintf", "-fls"]);
/** ripgrep options that run a program, by prefix: its preprocessor and its hostname program. */
const RG_RUNS = ["--pre", "--hostname-bin"];

/** An operator, or a word with quotes removed; `doc` marks the body of a quoted heredoc (#387). */
type Token = { op: string } | { word: string; doc?: true } | { stdin: true };

/**
 * A `$` that starts an expansion: a name, `{`, `(`, `[` (bash's old arithmetic), a digit, a special
 * parameter, `'` or `"`.
 */
const EXPANDS = /[A-Za-z_{([0-9@*#?$!'"-]/;
/** Characters that end an unquoted word. */
const BREAKS = new Set([" ", "\t", "\n", "|", "&", ";", "<", ">", "(", ")"]);
/** Unquoted, the shell replaces these with file names (a glob) or several words (a brace). */
const GLOBS = new Set(["*", "?", "[", "{", "}"]);

/**
 * The operator at `i`: `;` (a newline too), `|`, `||`, `&&`, a redirection (`>`, `>>`, `>&`, `&>`,
 * `&>>`); "refused" for one this does not take (`;;`, `|&`, a lone `&`, `>|`, any `<`, a
 * subshell's parentheses, a comment); null when a word starts there.
 */
function operatorAt(line: string, i: number): { op: string; length: number } | "refused" | null {
  const c = line[i]!;
  const next = line[i + 1];
  if (c === "\n" || c === ";") return next === ";" ? "refused" : { op: ";", length: 1 };
  if (c === "|") return next === "&" ? "refused" : next === "|" ? { op: "||", length: 2 } : { op: "|", length: 1 };
  if (c === "&") {
    if (next === "&") return { op: "&&", length: 2 };
    if (next !== ">") return "refused";
    return line[i + 2] === ">" ? { op: "&>>", length: 3 } : { op: "&>", length: 2 };
  }
  if (c === ">") {
    if (next === "|") return "refused";
    return next === ">" ? { op: ">>", length: 2 } : next === "&" ? { op: ">&", length: 2 } : { op: ">", length: 1 };
  }
  return "<()#".includes(c) ? "refused" : null;
}

/** The line as words (quotes removed) and operators, or null where it is not read whole. */
function tokens(line: string): Token[] | null {
  const out: Token[] = [];
  let i = 0;
  // The delimiter of a quoted heredoc whose body starts after the next newline outside a quote.
  let pending: string | null = null;
  while (i < line.length) {
    if (line[i] === " " || line[i] === "\t") {
      i++;
      continue;
    }
    const heredoc = heredocAt(line, i, pending);
    if (heredoc === "refused") return null;
    if (heredoc) {
      pending = heredoc.pending;
      if (heredoc.token) out.push(heredoc.token);
      i = heredoc.end;
      continue;
    }
    const op = operatorAt(line, i);
    if (op === "refused") return null;
    if (op) {
      out.push({ op: op.op });
      i += op.length;
      continue;
    }
    // A substitution is read only as a whole word in the quoted heredoc form.
    if (line.startsWith('"$(', i)) {
      const doc = quotedHeredoc(line, i);
      if (!doc || (doc.end < line.length && !BREAKS.has(line[doc.end]!))) return null;
      out.push({ word: doc.body, doc: true });
      i = doc.end;
      continue;
    }
    const word = readWord(line, i);
    if (!word) return null;
    i = word.end;
    // A word of digits alone right before `>` is the redirected descriptor: `2>/dev/null`.
    if (line[i] === ">" && /^\d+$/.test(word.raw)) {
      out.push({ op: `fd` });
      continue;
    }
    out.push({ word: word.value });
  }
  // A heredoc whose body never starts has no terminator: not read whole.
  return pending === null ? out : null;
}

/**
 * What a heredoc does at `i` (#492): its marker `<<'EOF'` (the delimiter becomes `pending`, the
 * command gets a `stdin` token), or the newline after the marker's line, where the body (up to the
 * delimiter alone on a line) is skipped. Null when none starts here, "refused" for one not read.
 */
function heredocAt(line: string, i: number, pending: string | null): { pending: string | null; token?: Token; end: number } | "refused" | null {
  if (pending !== null && line[i] === "\n") {
    const end = heredocEnd(line, i + 1, pending);
    return end === null ? "refused" : { pending: null, token: { op: ";" }, end };
  }
  if (!line.startsWith("<<", i)) return null;
  const open = HEREDOC_STDIN.exec(line.slice(i));
  const end = i + (open?.[0].length ?? 0);
  if (!open || pending !== null || (end < line.length && !BREAKS.has(line[end]!))) return "refused";
  return { pending: open[1] ?? open[2]!, token: { stdin: true }, end };
}

/**
 * A heredoc given to a command's standard input, its delimiter quoted (`<<'EOF'`, `<<"EOF"`), so
 * the shell expands nothing in the body (#492). `<<-` and an unquoted delimiter are not read.
 */
const HEREDOC_STDIN = /^<<[ \t]*(?:'([A-Za-z_][A-Za-z0-9_]*)'|"([A-Za-z_][A-Za-z0-9_]*)")/;

/**
 * Where a quoted heredoc's body ends: the offset after the first line from `start` that is the
 * delimiter alone and ends the line (or the text). Null when there is none or the body holds a NUL.
 */
function heredocEnd(line: string, start: number, delimiter: string): number | null {
  for (let at = start; at <= line.length; ) {
    const newline = line.indexOf("\n", at);
    const stop = newline < 0 ? line.length : newline;
    if (line.slice(at, stop) === delimiter) return line.slice(start, at).includes("\0") ? null : stop;
    if (newline < 0) return null;
    at = newline + 1;
  }
  return null;
}

/**
 * One word from `start`: its value with quotes removed and its raw text, or null when it holds
 * something the shell would expand or that does not end.
 */
function readWord(line: string, start: number): { value: string; raw: string; end: number } | null {
  let value = "";
  let i = start;
  const n = line.length;
  while (i < n && !BREAKS.has(line[i]!)) {
    const c = line[i]!;
    if (c === "\0" || c === "`" || GLOBS.has(c)) return null;
    if (c === "'") {
      const close = line.indexOf("'", i + 1);
      if (close < 0) return null;
      value += line.slice(i + 1, close);
      i = close + 1;
    } else if (c === '"') {
      const inner = doubleQuoted(line, i + 1);
      if (!inner) return null;
      value += inner.value;
      i = inner.end;
    } else if (c === "\\") {
      if (i + 1 >= n) return null;
      // A backslash-newline joins the lines; any other escaped character is itself.
      if (line[i + 1] !== "\n") value += line[i + 1];
      i += 2;
    } else if (c === "$") {
      if (i + 1 < n && EXPANDS.test(line[i + 1]!)) return null;
      value += c;
      i++;
    } else {
      value += c;
      i++;
    }
  }
  if (value.includes("\0")) return null;
  return { value, raw: line.slice(start, i), end: i };
}

/** The opening of a quoted heredoc's substitution, its delimiter quoted: `"$(cat <<'EOF'` and a newline. */
const HEREDOC_OPEN = /"\$\(cat[ \t]+<<[ \t]*'([A-Za-z_][A-Za-z0-9_]*)'[ \t]*\n/y;

/**
 * The word at `start` when it is exactly `"$(cat <<'EOF'` newline, the body, `EOF` alone on its
 * line, then `)"` (Claude Code's form for a commit message or a pull request's body, #387): its
 * body and where it ends. The delimiter is quoted, so the shell expands nothing in the body, and
 * the body ends at the first line that is the delimiter alone, as the shell reads it; anything
 * between that line and `)"` would run, so nothing may be. A body line that starts with the
 * delimiter but is not it alone (`EOF)`) can also end the substitution in bash, so it is not read.
 * Null for any other shape.
 */
function quotedHeredoc(line: string, start: number): { body: string; end: number } | null {
  HEREDOC_OPEN.lastIndex = start;
  const open = HEREDOC_OPEN.exec(line);
  if (!open) return null;
  const delimiter = open[1]!;
  const from = HEREDOC_OPEN.lastIndex;
  for (let at = from; ; ) {
    const newline = line.indexOf("\n", at);
    if (newline < 0) return null;
    const text = line.slice(at, newline);
    if (text === delimiter) {
      if (!line.startsWith(')"', newline + 1)) return null;
      const body = at === from ? "" : line.slice(from, at - 1);
      return body.includes("\0") ? null : { body, end: newline + 3 };
    }
    // Bash also ends the substitution at a line like `EOF)`, so what follows would run (#430).
    if (text.startsWith(delimiter)) return null;
    at = newline + 1;
  }
}

/** The inside of a `"…"` from `start` (after the quote), or null for an expansion or no end. */
function doubleQuoted(line: string, start: number): { value: string; end: number } | null {
  let value = "";
  for (let i = start; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') return { value, end: i + 1 };
    if (c === "`" || c === "\0") return null;
    if (c === "$" && i + 1 < line.length && EXPANDS.test(line[i + 1]!) && line[i + 1] !== '"') return null;
    if (c === "\\" && i + 1 < line.length && '"\\$`\n'.includes(line[i + 1]!)) {
      if (line[i + 1] !== "\n") value += line[i + 1];
      i++;
      continue;
    }
    value += c;
  }
  return null;
}

/** The words of one simple command, its allowed redirections taken out, or null for any other. */
function commandWords(part: Token[]): string[] | null {
  const words: string[] = [];
  for (let k = 0; k < part.length; k++) {
    const t = part[k]!;
    // A command that reads a heredoc runs on text this does not read: not a reader.
    if ("stdin" in t) return null;
    if ("word" in t) {
      // A heredoc's body is only ever a text option's value (`wordsOutsideText`), never a reader's.
      if (t.doc) return null;
      words.push(t.word);
      continue;
    }
    // A descriptor (`2`) is followed by its redirection; checked with it.
    const op = t.op === "fd" ? (part[++k] && "op" in part[k]! ? (part[k] as { op: string }).op : "") : t.op;
    const target = part[++k];
    if (!target || !("word" in target)) return null;
    const ok = op === ">&" ? target.word === "1" || target.word === "2" : [">", ">>", "&>", "&>>"].includes(op) && target.word === "/dev/null";
    if (!ok) return null;
  }
  return words;
}

/** `words` is a listed reader with none of its options that run or write. */
function reads(words: string[]): boolean {
  const [name, ...args] = words;
  if (!name || !READERS.has(name)) return false;
  if (name === "find") return !args.some((a) => FIND_ACTIONS.has(a));
  if (name === "rg") return !args.some((a) => RG_RUNS.some((o) => a.startsWith(o)));
  return true;
}

/**
 * The words of a command line that only reads (`readOnlyCommand`), as the program receives them,
 * every value a short option carries attached too (`withAttached`); null for any other line.
 */
export function readOnlyWords(line: string): string[] | null {
  const parts = commandsOf(line);
  if (!parts) return null;
  const all: string[] = [];
  for (const part of parts) {
    const words = commandWords(part);
    if (!words || !reads(words)) return null;
    all.push(...words);
  }
  return withAttached(all);
}

/** `readOnlyWords` for an argv run with no shell; null when it does not only read. */
export function readOnlyArgvWords(argv: string[]): string[] | null {
  return readOnlyArgv(argv) ? withAttached(argv) : null;
}

/**
 * True when `argv`, run directly with no shell, only reads: a listed reader by its bare name with
 * none of its options that run or write. Each word is what the program receives, so nothing is
 * split, unquoted or expanded; never join an argv and read it as a line (quotes in a word would
 * hide a word such as `-delete` from that reading). False for an empty argv or a word with a NUL.
 */
export function readOnlyArgv(argv: string[]): boolean {
  if (argv.some((w) => w.includes("\0"))) return false;
  return reads(argv);
}

/** The line's simple commands, split at `|`, `||`, `&&`, `;` and newlines, or null. */
function commandsOf(line: string): Token[][] | null {
  const all = tokens(line);
  if (!all || all.length === 0) return null;
  const parts: Token[][] = [[]];
  for (const t of all) {
    if ("op" in t && ["|", "||", "&&", ";"].includes(t.op)) parts.push([]);
    else parts[parts.length - 1]!.push(t);
  }
  // Only a `;` (or a newline) may end the line with nothing after it.
  const last = all[all.length - 1]!;
  if (parts[parts.length - 1]!.length === 0 && "op" in last && last.op === ";") parts.pop();
  return parts;
}

/**
 * True when `line` only reads: every command in it is a listed reader by its bare name, joined by
 * `|`, `&&`, `||`, `;` or a newline, with no redirection but to `/dev/null` or `2>&1`. False for
 * anything else, and for anything this cannot split whole.
 */
export function readOnlyCommand(line: string): boolean {
  const parts = commandsOf(line);
  return (
    !!parts &&
    parts.every((part) => {
      const words = commandWords(part);
      return !!words && reads(words);
    })
  );
}

const GH_BODY = ["--body", "-b"];
const GH_BODY_TITLE = [...GH_BODY, "--title", "-t"];
/** The options of those subcommands that read the text from a file, `-` being their standard input. */
const GH_BODY_FILE = new Set(["--body-file", "-F"]);

/**
 * Options whose value is text a program only sends or stores, never a path it opens nor a command
 * it runs (#387), by the command's leading words: the built-in `gh` subcommands that post a body,
 * a title or notes (`--body-file` and `-F` are files), `gh api`'s `--raw-field`, and `git commit`'s
 * message (`-F` is a file). Only those subcommands: an alias or an extension (`gh w -b x`) gives
 * its options any meaning, and short options mean other things elsewhere (`gh pr checkout -b` is
 * a branch). Only the exact option, its value as the next word or after `=`; for `git commit` also
 * a cluster of its flags that ends in `m` (`-am`, `-sm`); never an attached value (`-bx`), and
 * nothing after `--`.
 */
const TEXT_OPTIONS: { command: string[]; options: Set<string>; cluster?: RegExp; files?: Set<string> }[] = [
  { command: ["gh", "pr", "comment"], options: new Set(GH_BODY), files: GH_BODY_FILE },
  { command: ["gh", "pr", "review"], options: new Set(GH_BODY), files: GH_BODY_FILE },
  { command: ["gh", "pr", "create"], options: new Set(GH_BODY_TITLE), files: GH_BODY_FILE },
  { command: ["gh", "pr", "edit"], options: new Set(GH_BODY_TITLE), files: GH_BODY_FILE },
  { command: ["gh", "pr", "merge"], options: new Set([...GH_BODY, "--subject", "-t"]), files: GH_BODY_FILE },
  { command: ["gh", "issue", "comment"], options: new Set(GH_BODY), files: GH_BODY_FILE },
  { command: ["gh", "issue", "create"], options: new Set(GH_BODY_TITLE), files: GH_BODY_FILE },
  { command: ["gh", "issue", "edit"], options: new Set(GH_BODY_TITLE), files: GH_BODY_FILE },
  { command: ["gh", "release", "create"], options: new Set(["--notes", "--title"]), files: new Set(["--notes-file", "-F"]) },
  { command: ["gh", "release", "edit"], options: new Set(["--notes", "--title"]), files: new Set(["--notes-file", "-F"]) },
  { command: ["gh", "api"], options: new Set(["--raw-field"]) },
  // `-a`ll, `-e`dit, `-i`nclude, `-n`o-verify, `-o`nly, `-p`atch, `-q`uiet, `-s`ignoff, `-v`erbose:
  // flags that take no value, so the `m` that ends the cluster takes the next word.
  { command: ["git", "commit"], options: new Set(["--message", "-m"]), cluster: /^-[aeinopqsv]*m$/ },
];

/**
 * `args` (a command's words, program first) without the values of its text options. Null when a
 * word at an index in `docs` (a heredoc's body) is anything but such a value.
 */
function withoutText(args: string[], docs: ReadonlySet<number> = new Set()): string[] | null {
  const known = TEXT_OPTIONS.find((t) => t.command.every((w, j) => args[j] === w));
  const takesText = (a: string): boolean => !!known && (known.options.has(a) || !!known.cluster?.test(a));
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    if (docs.has(k)) return null;
    const a = args[k]!;
    if (a === "--") {
      for (let j = k; j < args.length; j++) if (docs.has(j)) return null;
      return [...out, ...args.slice(k)];
    }
    if (known?.options.has(a.split("=", 1)[0]!) && a.includes("=")) continue;
    out.push(a);
    if (takesText(a) && k + 1 < args.length) k++;
  }
  return out;
}

/**
 * `args` (a command's words, program first) is a known text command told to read its text from
 * its standard input (`--body-file -`), so a heredoc given to it is only that text (#492). Any
 * other command may run what it reads.
 */
function stdinIsText(args: string[]): boolean {
  const files = TEXT_OPTIONS.find((t) => t.command.every((w, j) => args[j] === w))?.files;
  if (!files) return false;
  const end = args.indexOf("--") < 0 ? args.length : args.indexOf("--");
  return args.slice(0, end).some((a, k) => (files.has(a) && args[k + 1] === "-") || [...files].some((f) => f.length > 2 && a === `${f}=-`));
}

/** The longest run of option letters read as a cluster; a longer one is not read whole. */
const CLUSTER_MAX = 32;

/**
 * `words` and, for each short option word, every value it may carry attached: what follows each
 * letter of its leading cluster (`-o.x` gives `.x`, `-xzf.x` gives `zf.x`, `f.x` and `.x`), since
 * a program reads `-o'.x'` as `-o` with the value `.x`. Null for a cluster longer than
 * `CLUSTER_MAX`, so the caller reads the command as text.
 */
function withAttached(words: string[]): string[] | null {
  const out: string[] = [];
  for (const w of words) {
    out.push(w);
    if (!/^-[^-]/.test(w)) continue;
    for (let k = 2; k < w.length && /[A-Za-z0-9]/.test(w[k - 1]!); k++) {
      if (k > CLUSTER_MAX) return null;
      out.push(w.slice(k));
    }
  }
  return out;
}

/**
 * The words of `line` a control-file check reads (#387): every word of every command, its
 * redirections' targets included, with quotes removed, and every value a short option carries
 * attached (`withAttached`), but not the value of a known text option (`TEXT_OPTIONS`): a
 * comment's body or a commit's message may name a control file. That value may be Claude Code's
 * quoted heredoc (`"$(cat <<'EOF'` … `EOF` `)"`), which expands nothing; anywhere else it is not
 * read whole. Null where this cannot split the line whole (as `readOnlyCommand`: an expansion, a
 * substitution, a glob, a subshell, a background `&`, any `<`, an unclosed quote), so the caller
 * reads it as text. A string check, like the rule it serves: a program named `gh` earlier on the
 * PATH is not seen.
 */
export function wordsOutsideText(line: string): string[] | null {
  const parts = commandsOf(line);
  if (!parts) return null;
  const out: string[] = [];
  for (const part of parts) {
    const args: string[] = [];
    const docs = new Set<number>();
    let target = false;
    let stdin = false;
    for (const t of part) {
      if ("stdin" in t) stdin = true;
      else if ("op" in t) target = t.op !== "fd";
      else if (target) {
        if (t.doc) return null;
        out.push(t.word);
        target = false;
      } else {
        if (t.doc) docs.add(args.length);
        args.push(t.word);
      }
    }
    const words = withoutText(args, docs);
    if (!words || (stdin && !stdinIsText(args))) return null;
    out.push(...words);
  }
  return withAttached(out);
}

/** `wordsOutsideText` for an argv run with no shell, word by word; null for a word with a NUL. */
export function argvOutsideText(argv: string[]): string[] | null {
  if (argv.some((w) => w.includes("\0"))) return null;
  const words = withoutText(argv);
  return words && withAttached(words);
}
