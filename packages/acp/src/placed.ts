// Where the path words of a command land (#556): the guard judges a word by the folder it names,
// so a `~`, a `$HOME` and a relative word are placed first, and a word that cannot be placed is
// said so, to fail closed.

import { isAbsolute, resolve } from "node:path";

import type { ToolCallView } from "./profile.js";

/** Keys of a command's raw input that hold the command it runs (Claude, Codex, crabagent; agy). */
export const COMMAND_KEY = /^(command|commandline)$/i;
/** A shell run on one script: Codex's `["bash", "-lc", "<script>"]`. */
export const SHELL = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z|da)?sh$/;

const HOME_WORD = /^(~|\$HOME|\$\{HOME\})(?=\/|$)/;
/** A word that is, or may be, a path: a `/`, a leading `~` or `.`/`..`. */
const PATH_WORD = /\/|^~|^\.\.?$/;
/** Words after which another program name stands: shell keywords and prefixes. */
const LEADERS = new Set(["{", "if", "then", "else", "elif", "do", "while", "until", "!", "time", "builtin", "command"]);
/** The builtins that change the folder the rest of the line runs in. */
const CD_WORDS = new Set(["cd", "pushd", "popd"]);
/** A word that sets a variable, or a builtin that runs text or sets one. */
const ASSIGNS = /^([A-Za-z_][A-Za-z0-9_]*=|export$|declare$|local$|eval$|source$|\.$)/;

/** A word of a command, as `scanLine` reads it. `cmd`: it is where a program name stands. */
interface LooseWord {
  text: string;
  cmd: boolean;
  /** Its `/` follows a `)` right before it, as in `$(pwd)/x`. */
  afterSubst: boolean;
  /** The simple command it belongs to (words between two operators share one). */
  seg: number;
  /** An unquoted `*`, `?`, `[`, `{` or `}`: the shell may replace the word with other names. */
  glob?: true;
  /** What a single-quoted part held, as written: a nested shell reads it again (`bash -c '…'`). */
  quoted?: string;
}

/**
 * The words of a shell line, cut at spaces and operators, not by the shell's own split (`commandCall`
 * in the bridge), so it also reads a line with an expansion, which that split refuses. Quotes are
 * dropped (`~/"../x"` is `~/../x`); a `$`, backquote, `~` or `{` inside single quotes is literal and
 * is hidden (`_`) so it is not judged as an expansion.
 */
function scanLine(line: string, ids: { n: number }, depth = 0): LooseWord[] {
  const words: LooseWord[] = [];
  let text = "";
  let quote = "";
  let quoted = "";
  let glob = false;
  let next = { cmd: true, afterSubst: false };
  let seg = ids.n++;
  const end = (operator: boolean): void => {
    if (text !== "") {
      words.push({ text, seg, ...next, ...(quoted !== "" ? { quoted } : {}), ...(glob && !/^[{}]$/.test(text) ? { glob: true as const } : {}) });
      // A program name follows these (`if cd x; then`, `{ cd x; }`, `time cd x`, `command cd x`).
      next = { cmd: next.cmd && LEADERS.has(text), afterSubst: false };
    }
    text = "";
    quoted = "";
    glob = false;
    if (operator) {
      next = { cmd: true, afterSubst: false };
      seg = ids.n++;
    }
  };
  // One more character of a word: a `${…}` as it stands, an unquoted glob character marked.
  const add = (k: number): number => {
    const c = line[k]!;
    const close = c === "$" && line[k + 1] === "{" ? line.indexOf("}", k) : -1;
    if (close > 0) {
      text += line.slice(k, close + 1);
      return close;
    }
    if (quote === "" && "*?[{}".includes(c)) glob = true;
    text += c;
    return k;
  };
  for (let k = 0; k < line.length; k++) {
    const c = line[k]!;
    if (quote === "'") {
      if (c === "'") quote = "";
      else {
        text += /[$`~{]/.test(c) ? "_" : c;
        quoted += c;
      }
    } else if (c === "'") quote = "'";
    else if (c === '"') quote = quote === '"' ? "" : '"';
    else if (c === "\\") {
      if (k + 1 < line.length && line[k + 1] !== "\n") text += line[k + 1];
      k++;
    } else if (/\s/.test(c)) end(c === "\n");
    else if (quote === "" && "|&;<>(".includes(c)) end(c !== "<" && c !== ">");
    else if (quote === "" && c === ")") {
      end(false);
      if (/^["']*\//.test(line.slice(k + 1))) next = { ...next, afterSubst: true };
    } else k = add(k);
  }
  end(false);
  // A nested shell reads a single-quoted script again: its words are judged too (`bash -c '…'`).
  const inner = depth < 3 ? words.flatMap((w) => (w.quoted !== undefined && /[\s;&|<>()]/.test(w.quoted) ? scanLine(w.quoted, ids, depth + 1) : [])) : [];
  return [...words, ...inner];
}

/**
 * The words of a command call's command fields (`COMMAND_KEY`): a string or a shell's script is
 * read as a shell line; any other argv, word by word.
 */
function looseWords(view: ToolCallView): LooseWord[] {
  if (view.kind !== "execute") return [];
  const ids = { n: 0 };
  return Object.entries(view.rawInput ?? {})
    .filter(([k]) => COMMAND_KEY.test(k))
    .flatMap(([, v]): LooseWord[] => {
      if (typeof v === "string") return scanLine(v, ids);
      if (!Array.isArray(v)) return [];
      const argv = v.filter((x): x is string => typeof x === "string");
      if (argv.length === 3 && SHELL.test(argv[0]!) && /^-l?c$/.test(argv[1]!)) return scanLine(argv[2]!, ids);
      const seg = ids.n++;
      return argv.map((text, n) => ({ text, seg, cmd: n === 0, afterSubst: false }));
    });
}

/** A word with an expansion or a `~` in a spot this cannot place. */
function unplaceable(w: LooseWord, assigns: boolean): boolean {
  const home = HOME_WORD.exec(w.text);
  const rest = home ? w.text.slice(home[0].length) : w.text;
  const slash = w.text.includes("/");
  if (/[$`]/.test(rest) && (slash || (w.text.startsWith("$") && assigns))) return true;
  if (w.afterSubst) return true;
  return (slash && /.~/.test(rest)) || (w.text.startsWith("~") && !home);
}

/**
 * The paths a word may hold: the word, and the tail a program may read as a path of its own: after
 * the first `=` (`--from-file=../x`), after a leading `@` (`curl -d @../x`) and after a short
 * option's letter (`-f../x`).
 */
function pathsIn(word: string): string[] {
  const tails = [word.slice(word.indexOf("=") + 1), word.replace(/^@/, ""), word.replace(/^-[A-Za-z]/, "")];
  return [...new Set([word, ...tails])].filter((t) => t !== "" && PATH_WORD.test(t));
}

/** Options that name the folder their own command runs in or reads from. */
const FOLDER_OPTION = /^(-C|--chdir|--directory|--git-dir|--work-tree)$/;
/** The same attached: `--chdir=x`, `-Cx`. */
const FOLDER_ATTACHED = /^(?:--(?:chdir|directory|git-dir|work-tree)=|-C)(.+)$/;

/** The folders a command's own options name (`git -C x`, `env --chdir=x`, `tar --directory x`). */
function optionFolders(words: LooseWord[], n: number): string[] {
  const w = words[n]!;
  const next = words[n + 1];
  if (FOLDER_OPTION.test(w.text)) return next && next.seg === w.seg ? [next.text] : [];
  const attached = FOLDER_ATTACHED.exec(w.text);
  return attached ? [attached[1]!] : [];
}

/** The `cd`/`pushd` target after the word at `n`: its first word that is not an option, or none. */
function cdTarget(words: LooseWord[], n: number): LooseWord | undefined {
  for (let k = n + 1; k < words.length && words[k]!.seg === words[n]!.seg; k++) if (words[k]!.text === "-" || !words[k]!.text.startsWith("-")) return words[k];
  return undefined;
}

/** The part of a glob word before its first unquoted glob character, up to its last `/` ("" for none). */
const globDir = (w: string): string => {
  const at = w.search(/[*?[{}]/);
  const pre = at < 0 ? w : w.slice(0, at);
  return pre.slice(0, pre.lastIndexOf("/") + 1);
};

/**
 * A command's path words, placed (#556): a leading `~`, `$HOME` or `${HOME}` is the run's `home`,
 * a relative word is from the folder the line is in (the `workdir`, then where each `cd` or `pushd`
 * whose target can be placed went; `git -C x`, `env -C x`, `tar --directory x` and the like move
 * only their own command), all folded, so they are judged as a literal path is. A glob word is
 * judged by its literal directory (`src/*.ts`: `src/`). `unplaced`: a path word that cannot be
 * placed: a variable or substitution (`$X/y`, `$(…)/y`, a bare `$X` where the line assigns
 * variables), a `~` past its start, `~name`, a glob whose directory is the run's folder, in it or
 * above it, or a relative word after a `popd` or a `cd` to a target that cannot be placed.
 */
export function placedWords(view: ToolCallView, workdir: string, home: string | null, runDir: string): { placed: string[]; unplaced: boolean } {
  const placed: string[] = [];
  let unplaced = false;
  const words = looseWords(view);
  const assigns = words.some((w) => ASSIGNS.test(w.text) && (w.cmd || w.text.includes("=")));
  let folders = [workdir];
  let lost = false;
  const from = (w: string, dirs: string[], gone: boolean): string[] | null => {
    const m = HOME_WORD.exec(w);
    if (m) return home === null ? null : [resolve(workdir, home + w.slice(m[0].length))];
    if (isAbsolute(w)) return [resolve(w)];
    return gone ? null : dirs.map((f) => resolve(f, w));
  };
  // Where a command with folder options of its own runs: its targets, besides the line's folders.
  const own = new Map<number, { dirs: string[]; gone: boolean }>();
  const ownOf = (seg: number): { dirs: string[]; gone: boolean } => {
    let got = own.get(seg);
    if (!got) {
      got = { dirs: [], gone: false };
      words.forEach((w, n) => {
        if (w.seg !== seg) return;
        for (const t of optionFolders(words, n)) {
          const at = unplaceable({ text: t, seg, cmd: false, afterSubst: false }, true) ? null : from(t, folders, lost);
          if (at === null) got!.gone = true;
          else {
            got!.dirs.push(...at);
            placed.push(...at);
          }
        }
      });
      own.set(seg, got);
    }
    return got;
  };
  const near = (p: string): boolean => p === runDir || p.startsWith(`${runDir}/`) || runDir.startsWith(p.endsWith("/") ? p : `${p}/`);
  words.forEach((w, n) => {
    if (w.cmd && CD_WORDS.has(w.text)) {
      const target = w.text === "popd" ? undefined : cdTarget(words, n);
      const at = w.text === "popd" ? null : target === undefined ? (home === null ? null : [home]) : target.text === "-" || unplaceable(target, true) ? null : from(target.text, folders, lost);
      if (at === null) lost = true;
      else {
        folders = [...folders, ...at];
        placed.push(...at);
      }
      return;
    }
    if (unplaceable(w, assigns)) {
      unplaced = true;
      return;
    }
    const mine = ownOf(w.seg);
    const dirs = [...folders, ...mine.dirs];
    const gone = lost || mine.gone;
    if (w.glob) {
      // A `..` after the segment with the glob may climb out of any of the folders it matches.
      const parts = w.text.split("/");
      const first = parts.findIndex((x) => /[*?[{}]/.test(x));
      if (parts.slice(first + 1).includes("..")) unplaced = true;
      const at = from(globDir(w.text) || ".", dirs, gone);
      if (at === null) unplaced = true;
      else {
        placed.push(...at);
        if (at.some(near)) unplaced = true;
      }
    } else if (PATH_WORD.test(w.text)) {
      for (const text of pathsIn(w.text)) {
        const at = from(text, dirs, gone);
        if (at === null) unplaced = true;
        else placed.push(...at);
      }
    }
  });
  return { placed, unplaced };
}
