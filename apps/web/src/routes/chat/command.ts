/**
 * A shell command laid out to read, one statement per line. Display only: the command that ran
 * (and what Copy gives) is the original text. Nothing is added or taken away but whitespace at the
 * places it is cut.
 *
 * It is cut after a top-level `;`, `&&` or `||`, and after `do` and `then`; the lines between
 * `do`/`then` and `done`/`fi` are set in two spaces, and `else` stands on a line of its own. Never
 * inside quotes, `$(…)`, `${…}`, `(…)`, `[[ … ]]` or backticks. When it cannot be sure (a heredoc, a comment, `case`'s `;;`, a command already on
 * several lines, quotes or brackets that do not close), it shows the command as it is.
 */
export function layoutCommand(command: string): string {
  const pieces = statements(command);
  if (pieces === null || pieces.length < 2) return command;

  const lines: string[] = [];
  let depth = 0;
  const put = (text: string, at: number) => lines.push(`${"  ".repeat(Math.max(0, at))}${text}`);
  for (const { text, sep } of pieces) {
    let body = text;
    // `do` and `then` close the line before them ("for …; do") and open a block.
    const opener = /^(do|then)(?:\s+|$)/.exec(body);
    if (opener && lines.length > 0) {
      lines[lines.length - 1] += ` ${opener[1]}`;
      depth++;
      body = body.slice(opener[0].length);
    }
    if (body === "" && sep === "") continue;
    // `done`, `fi` and `elif` close a block; `else` stands on its own line between two.
    if (/^(done|fi|elif)\b/.test(body)) depth--;
    const otherwise = /^else\s+/.exec(body);
    if (otherwise) {
      put("else", depth - 1);
      body = body.slice(otherwise[0].length);
    }
    put(sep === ";" ? `${body};` : sep ? `${body} ${sep}` : body, depth);
  }
  return lines.join("\n");
}

interface Statement {
  text: string;
  /** What ended it: `;`, `&&`, `||`, or nothing (the last one). */
  sep: "" | ";" | "&&" | "||";
}

/** The command's top-level statements, or null when it is not safe to cut. */
function statements(command: string): Statement[] | null {
  if (command.includes("\n")) return null;
  const out: Statement[] = [];
  /** What closes each open quote or bracket, innermost last. */
  const open: string[] = [];
  let start = 0;
  const cut = (end: number, sep: Statement["sep"], next: number) => {
    out.push({ text: command.slice(start, end).trim(), sep });
    start = next;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    const top = open.at(-1);
    if (top === "'") {
      if (c === "'") open.pop();
      continue;
    }
    if (c === "\\") {
      i++;
      continue;
    }
    if (top === "`") {
      if (c === "`") open.pop();
      continue;
    }
    if (top === '"') {
      if (c === '"') open.pop();
      else if (c === "`") open.push("`");
      else if (c === "$" && (command[i + 1] === "(" || command[i + 1] === "{")) {
        open.push(command[i + 1] === "(" ? ")" : "}");
        i++;
      }
      continue;
    }
    // Outside quotes: at the top level, or inside $( ), ( ) or ${ }.
    if (c === "'" || c === '"' || c === "`") {
      open.push(c);
      continue;
    }
    if (c === "$" && (command[i + 1] === "(" || command[i + 1] === "{")) {
      open.push(command[i + 1] === "(" ? ")" : "}");
      i++;
      continue;
    }
    if (c === "(") {
      open.push(")");
      continue;
    }
    // `[[ … ]]` holds its own `&&` and `||`.
    if (c === "[" && command[i + 1] === "[" && (i === 0 || /[\s;&|(!]/.test(command[i - 1]!))) {
      open.push("]]");
      i++;
      continue;
    }
    if (top === "]]" && c === "]" && command[i + 1] === "]") {
      open.pop();
      i++;
      continue;
    }
    if (c === ")" || (c === "}" && top === "}")) {
      if (top !== c) return null;
      open.pop();
      continue;
    }
    // A comment runs to the end of the line: where it starts is not ours to guess.
    if (c === "#" && (i === 0 || /[\s;&|(]/.test(command[i - 1]!))) return null;
    if (c === "<" && command[i + 1] === "<") return null;
    if (open.length > 0) continue;
    if (c === ";") {
      if (command[i + 1] === ";" || command[i + 1] === "&") return null;
      cut(i, ";", i + 1);
    } else if ((c === "&" || c === "|") && command[i + 1] === c) {
      // `>&&` or `|&&` is not an operator we know: leave the command whole.
      if (i > 0 && /[<>]/.test(command[i - 1]!)) return null;
      cut(i, c === "&" ? "&&" : "||", i + 2);
      i++;
    }
  }
  if (open.length > 0) return null;
  const last = command.slice(start).trim();
  if (last !== "") out.push({ text: last, sep: "" });
  if (out.some((s) => s.text === "")) return null;
  return out;
}
