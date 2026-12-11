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
/** A word that sets a variable, or a builtin that runs text or sets one. */
const ASSIGNS = /^([A-Za-z_][A-Za-z0-9_]*=|export$|declare$|local$|eval$|source$|\.$)/;

/** A word of a command, as `scanLine` reads it. `cmd`: it is where a program name stands. */
interface LooseWord {
  text: string;
  cmd: boolean;
  /** Its `/` follows a `)` right before it, as in `$(pwd)/x`. */
  afterSubst: boolean;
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
function scanLine(line: string, depth = 0): LooseWord[] {
  const words: LooseWord[] = [];
  let text = "";
  let quote = "";
  let quoted = "";
  let glob = false;
  let next = { cmd: true, afterSubst: false };
  const end = (operator: boolean): void => {
    if (text !== "") {
      words.push({ text, ...next, ...(quoted !== "" ? { quoted } : {}), ...(glob ? { glob: true as const } : {}) });
      next = { cmd: false, afterSubst: false };
    }
    text = "";
    quoted = "";
    glob = false;
    if (operator) next = { cmd: true, afterSubst: false };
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
  const inner = depth < 3 ? words.flatMap((w) => (w.quoted !== undefined && /[\s;&|<>()]/.test(w.quoted) ? scanLine(w.quoted, depth + 1) : [])) : [];
  return [...words, ...inner];
}

/**
 * The words of a command call's command fields (`COMMAND_KEY`): a string or a shell's script is
 * read as a shell line; any other argv, word by word.
 */
function looseWords(view: ToolCallView): LooseWord[] {
  if (view.kind !== "execute") return [];
  return Object.entries(view.rawInput ?? {})
    .filter(([k]) => COMMAND_KEY.test(k))
    .flatMap(([, v]): LooseWord[] => {
      if (typeof v === "string") return scanLine(v);
      if (!Array.isArray(v)) return [];
      const argv = v.filter((x): x is string => typeof x === "string");
      if (argv.length === 3 && SHELL.test(argv[0]!) && /^-l?c$/.test(argv[1]!)) return scanLine(argv[2]!);
      return argv.map((text, n) => ({ text, cmd: n === 0, afterSubst: false }));
    });
}

/** A word with an expansion or a `~` or brace in a spot this cannot place. */
function unplaceable(w: LooseWord, assigns: boolean): boolean {
  const home = HOME_WORD.exec(w.text);
  const rest = home ? w.text.slice(home[0].length) : w.text;
  const slash = w.text.includes("/");
  if (/[$`]/.test(rest) && (slash || (w.text.startsWith("$") && assigns))) return true;
  if (w.afterSubst || (w.glob && (slash || PATH_WORD.test(w.text)))) return true;
  return (slash && /.~|\{/.test(rest)) || (w.text.startsWith("~") && !home);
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

/** Words that change the folder the rest of the line runs in, or name another one to run in. */
const FOLDER_CHANGE = /^(cd|pushd|popd|-C.*|--(chdir|git-dir|work-tree|directory)(=.*)?)$/;

/**
 * A command's path words, placed (#556): a leading `~`, `$HOME` or `${HOME}` is the run's `home`
 * and a relative word is from the `workdir`, folded, so they are judged as a literal path is.
 * `unplaced`: a path word that cannot be placed: a variable or substitution (`$X/y`, `$(…)/y`, a
 * bare `$X` where the line assigns variables), a `~` past its start, `~name`, an unquoted glob or
 * brace, or any relative word (and the word after a folder change) in a line that changes folder
 * (`FOLDER_CHANGE`), since the workdir is then not where it runs.
 */
export function placedWords(view: ToolCallView, workdir: string, home: string | null): { placed: string[]; unplaced: boolean } {
  const placed: string[] = [];
  let unplaced = false;
  const words = looseWords(view);
  const assigns = words.some((w) => ASSIGNS.test(w.text) && (w.cmd || w.text.includes("=")));
  const moves = words.some((w) => FOLDER_CHANGE.test(w.text));
  const place = (w: string): string[] | null => {
    const m = HOME_WORD.exec(w);
    if (m) return home === null ? null : [resolve(workdir, home + w.slice(m[0].length))];
    if (isAbsolute(w)) return [resolve(w)];
    return moves ? null : [resolve(workdir, w)];
  };
  words.forEach((w, n) => {
    const target = n > 0 && FOLDER_CHANGE.test(words[n - 1]!.text) && !w.cmd;
    if (unplaceable(w, assigns)) unplaced = true;
    else if (PATH_WORD.test(w.text) || target) {
      for (const text of pathsIn(w.text).concat(target ? [w.text] : [])) {
        const at = place(text);
        if (at === null) unplaced = true;
        else placed.push(...at);
      }
    }
  });
  return { placed, unplaced };
}
