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

type Token = { op: string } | { word: string };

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
  while (i < line.length) {
    if (line[i] === " " || line[i] === "\t") {
      i++;
      continue;
    }
    const op = operatorAt(line, i);
    if (op === "refused") return null;
    if (op) {
      out.push({ op: op.op });
      i += op.length;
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
  return out;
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
    if ("word" in t) {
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

/**
 * Options whose value is text a program only sends or stores, never a path it opens nor a command
 * it runs (#387), by the program's bare name: `gh`'s bodies, titles and notes (any subcommand: no
 * `gh` command takes a file under these names; `--body-file`, `-F` and `-f` are not text), and
 * `git commit`'s message (`-F` is a file). Only the exact option, its value as the next word or
 * after `=`; never an attached short value (`-bx`), and nothing after `--`.
 */
const TEXT_OPTIONS: { program: string; sub?: string; options: Set<string> }[] = [
  { program: "gh", options: new Set(["--body", "-b", "--title", "-t", "--notes", "--raw-field"]) },
  { program: "git", sub: "commit", options: new Set(["--message", "-m"]) },
];

/** `args` (a command's words, program first) without the values of its text options. */
function withoutText(args: string[]): string[] {
  const [program, sub] = args;
  const known = TEXT_OPTIONS.find((t) => t.program === program && (t.sub === undefined || t.sub === sub));
  if (!known) return args;
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!;
    if (a === "--") return [...out, ...args.slice(k)];
    if (known.options.has(a.split("=", 1)[0]!) && a.includes("=")) continue;
    out.push(a);
    if (known.options.has(a) && k + 1 < args.length) k++;
  }
  return out;
}

/**
 * The words of `line` a control-file check reads (#387): every word of every command, its
 * redirections' targets included, with quotes removed, but not the value of a known text option
 * (`TEXT_OPTIONS`): a comment's body or a commit's message may name a control file. Null where
 * this cannot split the line whole (as `readOnlyCommand`: an expansion, a substitution, a glob, a
 * subshell, a background `&`, any `<`, an unclosed quote), so the caller reads it as text. A string
 * check, like the rule it serves: a program named `gh` earlier on the PATH, or an alias, is not seen.
 */
export function wordsOutsideText(line: string): string[] | null {
  const parts = commandsOf(line);
  if (!parts) return null;
  const out: string[] = [];
  for (const part of parts) {
    const args: string[] = [];
    let target = false;
    for (const t of part) {
      if ("op" in t) target = t.op !== "fd";
      else if (target) {
        out.push(t.word);
        target = false;
      } else args.push(t.word);
    }
    out.push(...withoutText(args));
  }
  return out;
}

/** `wordsOutsideText` for an argv run with no shell, word by word; null for a word with a NUL. */
export function argvOutsideText(argv: string[]): string[] | null {
  return argv.some((w) => w.includes("\0")) ? null : withoutText(argv);
}
